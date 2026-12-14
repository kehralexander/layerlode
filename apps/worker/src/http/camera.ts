import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  CameraHub,
  cameraEndpoints,
  fetchCameraSnapshot,
  openCameraStream,
  verifyCameraTicket,
  type CameraFailure,
  type PrintHostConfig,
} from '@pb/core'

/**
 * Printer cameras, relayed to the browser.
 *
 *   GET /api/camera/<hostId>/stream?expires&token    MJPEG
 *   GET /api/camera/<hostId>/snapshot?expires&token  one JPEG
 *
 * Here rather than in the web process because a stream is a long-lived
 * response that never ends on its own, and the web tier never streams. And
 * relayed rather than linked because the camera lives on KX-Bridge, which has
 * no authentication and can start prints: its address and API key stay here.
 *
 * As with ZIPs and backups the worker has no sessions; the web tier checks
 * who may watch and signs a link naming the printer (core/camera-ticket).
 * A stream ends when its link expires, so the page fetches a new link, and
 * someone who has lost access since is refused then.
 *
 * All viewers of one printer share one upstream connection (core/camera-hub).
 * Each viewer is sent only the newest frame: while its connection is still
 * busy with the last one, newer frames replace the one waiting and older ones
 * are dropped. A slow phone sees a lower frame rate; it never makes the worker
 * buffer.
 */

const BOUNDARY = 'printbenchframe'
const CRLF = Buffer.from('\r\n')

/** A stream lasts no longer than this, whatever its link says. */
const MAX_STREAM_MS = 15 * 60 * 1000

export interface CameraRelayOptions {
  /** The printer, with its API key decrypted, or null if there is none. */
  findHost: (hostId: string) => Promise<PrintHostConfig | null>
  secret?: () => string | undefined
  fetchImpl?: typeof fetch
  /** How long an upstream stays open after its last viewer leaves. */
  idleMs?: number
}

export interface CameraRelayStats {
  upstreams: number
  viewers: number
  /** Bytes queued for viewers and not yet handed to the network. */
  buffered: number
  /** Frames a viewer was too slow for and never got. */
  dropped: number
}

export function createCameraRelay(options: CameraRelayOptions) {
  const hub = new CameraHub({ idleMs: options.idleMs })
  const secret = options.secret ?? (() => process.env.BETTER_AUTH_SECRET)
  const fetchImpl = options.fetchImpl ?? fetch
  const viewers = new Set<{ response: ServerResponse; pending: Buffer | null }>()
  let dropped = 0

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const match = /^\/api\/camera\/([0-9a-f-]{36})\/(stream|snapshot)$/i.exec(url.pathname)
    if (!match) return json(response, 404, { error: 'not-found' })
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json(response, 405, { error: 'method-not-allowed' })
    }
    const hostId = match[1]!.toLowerCase()
    const kind = match[2] as 'stream' | 'snapshot'

    const key = secret()
    if (!key) return json(response, 500, { error: 'not-configured' })
    const expires = Number(url.searchParams.get('expires') ?? 0)
    if (!verifyCameraTicket(key, hostId, url.searchParams.get('token'), expires)) {
      return json(response, 403, { error: 'forbidden' })
    }

    const host = await options.findHost(hostId)
    if (!host || !cameraEndpoints(host)) return json(response, 404, { error: 'no-camera' })

    if (kind === 'snapshot') return snapshot(hostId, host, response)
    return stream(hostId, host, expires, request, response)
  }

  async function snapshot(hostId: string, host: PrintHostConfig, response: ServerResponse) {
    // Someone is watching already: their newest frame is newer than asking.
    const latest = hub.latest(hostId)
    const result = latest
      ? { ok: true as const, jpeg: latest }
      : await fetchCameraSnapshot(host, { fetchImpl })
    if (!result.ok) return failed(response, result.reason)
    response.writeHead(200, {
      'content-type': 'image/jpeg',
      'content-length': result.jpeg.length,
      'cache-control': 'no-store',
    })
    response.end(result.jpeg)
  }

  async function stream(
    hostId: string,
    host: PrintHostConfig,
    expires: number,
    request: IncomingMessage,
    response: ServerResponse,
  ) {
    const viewer = { response, pending: null as Buffer | null }
    let busy = false
    let started = false
    let finished = false
    let stop = () => {}

    const send = (jpeg: Buffer) => {
      const part = Buffer.concat([
        Buffer.from(
          `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
        ),
        jpeg,
        CRLF,
      ])
      if (response.write(part)) return
      busy = true
      response.once('drain', () => {
        busy = false
        const next = viewer.pending
        viewer.pending = null
        if (next && !finished) send(next)
      })
    }

    const finish = () => {
      if (finished) return
      finished = true
      clearTimeout(lifetime)
      viewers.delete(viewer)
      viewer.pending = null
      stop()
      if (started && !response.writableEnded) response.end()
    }

    // The link's expiry ends the stream; see the top of the file.
    const lifetime = setTimeout(finish, Math.min(MAX_STREAM_MS, Math.max(0, expires - Date.now())))
    request.on('close', finish)

    const watched = await hub.watch(
      hostId,
      {
        frame: (jpeg) => {
          if (!started || finished) return
          if (busy) {
            if (viewer.pending) dropped += 1
            viewer.pending = jpeg
            return
          }
          send(jpeg)
        },
        end: finish,
      },
      (signal) => openCameraStream(host, { fetchImpl, signal }),
    )

    if (!watched.ok) {
      finished = true
      clearTimeout(lifetime)
      return failed(response, watched.reason)
    }
    stop = watched.stop
    if (finished) return stop()

    response.writeHead(200, {
      'content-type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      'cache-control': 'no-store',
      // nginx would otherwise hold frames back to fill its buffer.
      'x-accel-buffering': 'no',
    })
    started = true
    viewers.add(viewer)
    // The newest frame went out before the headers could; send it now.
    const first = hub.latest(hostId)
    if (first) send(first)
  }

  return {
    handle,
    /** Ends every stream: on shutdown, and before a restore replaces the printers. */
    closeAll: () => hub.closeAll(),
    stats: (): CameraRelayStats => {
      let buffered = 0
      for (const viewer of viewers) {
        buffered += viewer.response.writableLength + (viewer.pending?.length ?? 0)
      }
      return { upstreams: hub.upstreams, viewers: viewers.size, buffered, dropped }
    },
  }
}

export type CameraRelay = ReturnType<typeof createCameraRelay>

/** What the page shows for each, keyed on `error`. */
function failed(response: ServerResponse, reason: CameraFailure): void {
  switch (reason) {
    case 'off':
      return json(response, 503, { error: 'camera-off' }, { 'retry-after': '5' })
    case 'unsupported':
      return json(response, 404, { error: 'no-camera' })
    default:
      return json(response, 502, { error: 'unavailable' })
  }
}

function json(
  response: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): void {
  if (response.headersSent) {
    response.end()
    return
  }
  response.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...headers,
  })
  response.end(JSON.stringify(body))
}
