import {
  MAX_CAMERA_FRAME_BYTES,
  MjpegParser,
  type CameraFailure,
  type CameraStreamResult,
} from './printer-camera'

/**
 * One camera connection per printer, however many people are watching.
 *
 * Printer cameras tolerate very few clients (the Kobra X answers 429 past its
 * limit), and a small board should not encode the same picture once per open
 * tab. So the first viewer opens the upstream, later viewers join it, and each
 * gets every frame as it is parsed. What a viewer does with a frame it cannot
 * send yet is its own business (the worker keeps only the newest), so the hub
 * holds nothing per viewer.
 *
 * The upstream closes a little after the last viewer leaves rather than at
 * once, so a page renewing its link, or a reload, does not reconnect to the
 * printer. It also closes if the printer goes quiet.
 */

export interface CameraViewer {
  frame(jpeg: Buffer): void
  /** The upstream ended or failed; no more frames will come. */
  end(): void
}

export type WatchResult = { ok: true; stop: () => void } | { ok: false; reason: CameraFailure }

export interface CameraHubOptions {
  /** How long an upstream with no viewers stays open. */
  idleMs?: number
  /** An upstream that sends nothing for this long is closed. */
  stallMs?: number
  maxFrameBytes?: number
}

interface Channel {
  controller: AbortController
  viewers: Set<CameraViewer>
  /** Viewers waiting for the upstream to answer. */
  joining: number
  latest: Buffer | null
  ready: Promise<{ ok: true } | { ok: false; reason: CameraFailure }>
  idle: ReturnType<typeof setTimeout> | null
  closed: boolean
}

export class CameraHub {
  private readonly channels = new Map<string, Channel>()
  private readonly idleMs: number
  private readonly stallMs: number
  private readonly maxFrameBytes: number

  constructor(options: CameraHubOptions = {}) {
    this.idleMs = options.idleMs ?? 10_000
    this.stallMs = options.stallMs ?? 20_000
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_CAMERA_FRAME_BYTES
  }

  /**
   * Adds a viewer to `key`'s camera, opening it with `open` if nobody is
   * watching yet. A joining viewer gets the newest frame straight away.
   */
  async watch(
    key: string,
    viewer: CameraViewer,
    open: (signal: AbortSignal) => Promise<CameraStreamResult>,
  ): Promise<WatchResult> {
    const channel = this.channels.get(key) ?? this.connect(key, open)
    if (channel.idle) {
      clearTimeout(channel.idle)
      channel.idle = null
    }
    channel.joining += 1
    const ready = await channel.ready
    channel.joining -= 1
    if (!ready.ok) return ready
    if (channel.closed) return { ok: false, reason: 'unreachable' }

    channel.viewers.add(viewer)
    if (channel.latest) viewer.frame(channel.latest)
    let stopped = false
    return {
      ok: true,
      stop: () => {
        if (stopped) return
        stopped = true
        this.leave(key, channel, viewer)
      },
    }
  }

  /** The newest frame of a camera someone is watching, if any. */
  latest(key: string): Buffer | null {
    const channel = this.channels.get(key)
    return channel && !channel.closed ? channel.latest : null
  }

  /** Open upstream connections. */
  get upstreams(): number {
    return this.channels.size
  }

  /** Ends every camera, for shutdown and for a restore replacing the printers. */
  closeAll(): void {
    for (const [key, channel] of this.channels) this.close(key, channel)
  }

  private connect(key: string, open: (signal: AbortSignal) => Promise<CameraStreamResult>) {
    const controller = new AbortController()
    const channel: Channel = {
      controller,
      viewers: new Set(),
      joining: 0,
      latest: null,
      ready: Promise.resolve({ ok: true }),
      idle: null,
      closed: false,
    }
    this.channels.set(key, channel)
    channel.ready = open(controller.signal).then(
      (result) => {
        if (!result.ok) {
          this.close(key, channel)
          return { ok: false as const, reason: result.reason }
        }
        if (channel.closed) {
          void result.body.cancel().catch(() => undefined)
          return { ok: false as const, reason: 'unreachable' as const }
        }
        void this.pump(key, channel, result.body, result.boundary)
        return { ok: true as const }
      },
      () => {
        this.close(key, channel)
        return { ok: false as const, reason: 'unreachable' as const }
      },
    )
    return channel
  }

  private async pump(
    key: string,
    channel: Channel,
    body: ReadableStream<Uint8Array>,
    boundary: string | null,
  ): Promise<void> {
    const parser = new MjpegParser(boundary, this.maxFrameBytes)
    const reader = body.getReader()
    const stall = setTimeout(() => this.close(key, channel), this.stallMs)
    stall.unref?.()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done || channel.closed) break
        stall.refresh()
        for (const frame of parser.push(value)) {
          channel.latest = frame
          for (const viewer of channel.viewers) viewer.frame(frame)
        }
      }
    } catch {
      // Aborted, or the printer dropped the connection: either way it is over.
    } finally {
      clearTimeout(stall)
      reader.cancel().catch(() => undefined)
      this.close(key, channel)
    }
  }

  private leave(key: string, channel: Channel, viewer: CameraViewer): void {
    channel.viewers.delete(viewer)
    if (channel.closed || channel.viewers.size > 0 || channel.joining > 0) return
    channel.idle = setTimeout(() => {
      if (channel.viewers.size === 0 && channel.joining === 0) this.close(key, channel)
    }, this.idleMs)
    channel.idle.unref?.()
  }

  private close(key: string, channel: Channel): void {
    if (this.channels.get(key) === channel) this.channels.delete(key)
    if (channel.closed) return
    channel.closed = true
    if (channel.idle) clearTimeout(channel.idle)
    channel.controller.abort()
    const viewers = [...channel.viewers]
    channel.viewers.clear()
    for (const viewer of viewers) viewer.end()
  }
}
