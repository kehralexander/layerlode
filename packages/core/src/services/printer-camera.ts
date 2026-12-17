/**
 * A printer's camera: where it is, how to read it, how to switch it on, and
 * the chamber light that decides whether there is anything to see.
 *
 * Only KX-Bridge for now. It serves its printer's camera as MJPEG at
 * /api/camera/stream and the newest frame as a JPEG at /api/camera/snapshot,
 * and answers 503 while it has no picture — the printer has not reported a
 * camera yet, or the camera is off. Plain Moonraker hosts advertise their
 * webcams at /server/webcams/list, often with URLs relative to the Pi's own
 * nginx; adding them means one more case in cameraEndpoints(), with the
 * discovered URLs held to the host's own origin as the endpoint is.
 *
 * The browser never talks to any of this. The bridge has no authentication at
 * all and can start prints, so its address and the API key stay on the server
 * and the worker relays the picture (apps/worker/src/http/camera.ts).
 */

import {
  baseUrl,
  describeHttpError,
  describeNetworkError,
  isValidEndpoint,
  type PrintHostConfig,
  type PrintHostProtocol,
} from './print-hosts'

export interface CameraEndpoints {
  /** multipart/x-mixed-replace MJPEG. */
  stream: string
  /** A single JPEG. */
  snapshot: string
  /** POST to switch the camera on, when the host can. */
  start: string | null
}

/** Whether PrintBench can show this kind of host's camera at all. */
export function hasCamera(protocol: PrintHostProtocol): boolean {
  return protocol === 'kx-bridge'
}

/** Where a host's camera is, or null when it has none PrintBench can show. */
export function cameraEndpoints(
  host: Pick<PrintHostConfig, 'protocol' | 'endpoint'>,
): CameraEndpoints | null {
  if (!hasCamera(host.protocol) || !isValidEndpoint(host.endpoint)) return null
  const base = baseUrl(host.endpoint)
  switch (host.protocol) {
    case 'kx-bridge':
      return {
        stream: `${base}/api/camera/stream`,
        snapshot: `${base}/api/camera/snapshot`,
        start: `${base}/api/camera/start`,
      }
    default:
      return null
  }
}

/**
 * Why there is no picture.
 *
 * off: the host answered and has no picture (KX-Bridge's 503).
 * unreachable: no answer, or not one that made sense.
 * refused: the host turned the API key down.
 * unsupported: not a host with a camera PrintBench can show.
 */
export type CameraFailure = 'off' | 'unreachable' | 'refused' | 'unsupported'

export type CameraStreamResult =
  | { ok: true; body: ReadableStream<Uint8Array>; boundary: string | null }
  | { ok: false; reason: CameraFailure; error?: string }

export type CameraSnapshotResult =
  { ok: true; jpeg: Buffer } | { ok: false; reason: CameraFailure; error?: string }

/**
 * The bridge holds its answer back for up to five seconds while it waits for a
 * first frame, then says 503. A little longer than that, so its 503 wins.
 */
const CAMERA_CONNECT_TIMEOUT_MS = 8_000

/** A 640 px JPEG is 30-60 KB; anything near this is not a camera frame. */
export const MAX_CAMERA_FRAME_BYTES = 4 * 1024 * 1024

function headersFor(host: PrintHostConfig): Record<string, string> {
  return host.apiKey ? { 'x-api-key': host.apiKey } : {}
}

/** Reads and releases the body of a refusal. */
async function failureFor(
  response: Response,
): Promise<{ ok: false; reason: CameraFailure; error?: string }> {
  if (response.status === 503) {
    void response.body?.cancel().catch(() => undefined)
    return { ok: false, reason: 'off' }
  }
  const error = await describeHttpError(response)
  const refused = response.status === 401 || response.status === 403
  return { ok: false, reason: refused ? 'refused' : 'unreachable', error }
}

/**
 * Opens the host's MJPEG stream. Resolves once the host has answered; the body
 * then runs until `signal` aborts or the host ends it.
 *
 * The connect timeout is its own timer rather than AbortSignal.timeout(),
 * which would also cut the stream off once it had started.
 */
export async function openCameraStream(
  host: PrintHostConfig,
  { fetchImpl = fetch, signal }: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<CameraStreamResult> {
  const endpoints = cameraEndpoints(host)
  if (!endpoints) return { ok: false, reason: 'unsupported' }

  const controller = new AbortController()
  const forward = () => controller.abort(signal?.reason)
  if (signal?.aborted) forward()
  signal?.addEventListener('abort', forward, { once: true })
  const timer = setTimeout(
    () => controller.abort(new DOMException('Camera did not answer', 'TimeoutError')),
    CAMERA_CONNECT_TIMEOUT_MS,
  )

  try {
    const response = await fetchImpl(endpoints.stream, {
      headers: headersFor(host),
      signal: controller.signal,
    })
    if (!response.ok || !response.body) {
      signal?.removeEventListener('abort', forward)
      return response.ok
        ? { ok: false, reason: 'unreachable', error: 'The camera sent nothing.' }
        : await failureFor(response)
    }
    return {
      ok: true,
      body: response.body,
      boundary: multipartBoundary(response.headers.get('content-type')),
    }
  } catch (error) {
    signal?.removeEventListener('abort', forward)
    return { ok: false, reason: 'unreachable', error: describeNetworkError(error, host.endpoint) }
  } finally {
    clearTimeout(timer)
  }
}

/** One JPEG from the host. */
export async function fetchCameraSnapshot(
  host: PrintHostConfig,
  { fetchImpl = fetch }: { fetchImpl?: typeof fetch } = {},
): Promise<CameraSnapshotResult> {
  const endpoints = cameraEndpoints(host)
  if (!endpoints) return { ok: false, reason: 'unsupported' }
  try {
    const response = await fetchImpl(endpoints.snapshot, {
      headers: headersFor(host),
      signal: AbortSignal.timeout(CAMERA_CONNECT_TIMEOUT_MS),
    })
    if (!response.ok) return await failureFor(response)
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > MAX_CAMERA_FRAME_BYTES) {
      void response.body?.cancel().catch(() => undefined)
      return { ok: false, reason: 'unreachable', error: 'The snapshot is too large.' }
    }
    const jpeg = Buffer.from(await response.arrayBuffer())
    if (!isJpeg(jpeg) || jpeg.length > MAX_CAMERA_FRAME_BYTES) {
      return { ok: false, reason: 'unreachable', error: 'The camera did not send a picture.' }
    }
    return { ok: true, jpeg }
  } catch (error) {
    return { ok: false, reason: 'unreachable', error: describeNetworkError(error, host.endpoint) }
  }
}

/**
 * Asks the printer to switch its camera on.
 *
 * KX-Bridge passes this on to the printer and waits up to eight seconds for it
 * to confirm. There is deliberately no counterpart: others may be watching
 * (the bridge's own page, a slicer), and KX-Bridge's stop also suppresses its
 * camera_on_print for the rest of the print.
 */
export async function startPrinterCamera(
  host: PrintHostConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const start = cameraEndpoints(host)?.start
  if (!start) return { ok: false, error: `${host.name} has no camera PrintBench can switch on.` }
  try {
    const response = await fetchImpl(start, {
      method: 'POST',
      headers: headersFor(host),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return { ok: false, error: await describeHttpError(response) }
    void response.body?.cancel().catch(() => undefined)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: describeNetworkError(error, host.endpoint) }
  }
}

/** Whether PrintBench can switch this kind of host's chamber light. */
export function hasLight(protocol: PrintHostProtocol): boolean {
  return protocol === 'kx-bridge'
}

/** A status page polls this; the light control should not hold the page up. */
const LIGHT_TIMEOUT_MS = 5_000

/**
 * Whether the chamber light is on, as KX-Bridge last heard from the printer
 * (`light_on` in GET /api/state). Null when it cannot tell: another kind of
 * host, a bridge that does not answer, or one too old to report the light.
 */
export async function readPrinterLight(
  host: PrintHostConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean | null> {
  if (!hasLight(host.protocol) || !isValidEndpoint(host.endpoint)) return null
  try {
    const response = await fetchImpl(`${baseUrl(host.endpoint)}/api/state`, {
      headers: { ...headersFor(host), accept: 'application/json' },
      signal: AbortSignal.timeout(LIGHT_TIMEOUT_MS),
      cache: 'no-store',
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      return null
    }
    const state = (await response.json()) as unknown
    const on =
      state && typeof state === 'object' ? (state as Record<string, unknown>).light_on : undefined
    return typeof on === 'boolean' ? on : null
  } catch {
    return null
  }
}

/**
 * Switches the chamber light on or off.
 *
 * Unlike the camera, off is fine: the light only matters to whoever is
 * looking, and nothing else on the bridge depends on it. No brightness is
 * sent, so the bridge keeps the one last set on the printer or its own page.
 */
export async function setPrinterLight(
  host: PrintHostConfig,
  on: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!hasLight(host.protocol) || !isValidEndpoint(host.endpoint)) {
    return { ok: false, error: `${host.name} has no light PrintBench can switch.` }
  }
  try {
    const response = await fetchImpl(`${baseUrl(host.endpoint)}/api/light`, {
      method: 'POST',
      headers: { ...headersFor(host), 'content-type': 'application/json' },
      body: JSON.stringify({ on }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return { ok: false, error: await describeHttpError(response) }
    void response.body?.cancel().catch(() => undefined)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: describeNetworkError(error, host.endpoint) }
  }
}

/** The boundary named in a multipart Content-Type, without its leading dashes. */
export function multipartBoundary(contentType: string | null | undefined): string | null {
  if (!contentType || !/^\s*multipart\//i.test(contentType)) return null
  const match = /;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType)
  const boundary = match?.[1] ?? match?.[2]
  // Some servers put the dashes in the header too; the body adds its own.
  return boundary ? boundary.replace(/^--/, '') : null
}

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8
}

const HEADER_END = Buffer.from('\r\n\r\n')
const SOI = Buffer.from([0xff, 0xd8])
const EOI = Buffer.from([0xff, 0xd9])
/** Part headers are a few lines; more than this is not a part header. */
const MAX_HEADER_BYTES = 4096

/**
 * Splits an MJPEG byte stream into JPEG frames, however the chunks fall.
 *
 * Parts are cut by Content-Length when a part says it, which is what
 * KX-Bridge sends and is immune to the boundary appearing inside a picture,
 * and at the next boundary otherwise. Without a boundary at all it falls back
 * to JPEG start and end markers.
 *
 * Memory is bounded by `maxFrameBytes`: a part larger than that is skipped
 * without being held, and data that never comes to a boundary is dropped.
 * Whatever is not a JPEG is dropped too, so garbage never reaches a viewer.
 */
export class MjpegParser {
  private buffer: Buffer = Buffer.alloc(0)
  /** Bytes of an oversized part still to be thrown away. */
  private skip = 0
  private readonly delimiter: Buffer | null

  constructor(
    boundary: string | null,
    private readonly maxFrameBytes = MAX_CAMERA_FRAME_BYTES,
  ) {
    this.delimiter = boundary ? Buffer.from(`--${boundary}`) : null
  }

  push(chunk: Uint8Array): Buffer[] {
    let data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    if (this.skip > 0) {
      const dropped = Math.min(this.skip, data.length)
      this.skip -= dropped
      data = data.subarray(dropped)
    }
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, data]) : data

    const frames: Buffer[] = []
    const keep = (frame: Buffer) => {
      if (isJpeg(frame) && frame.length <= this.maxFrameBytes) frames.push(Buffer.from(frame))
    }
    if (this.delimiter) this.byBoundary(this.delimiter, keep)
    else this.byMarkers(keep)
    // Detach from the chunk the remainder was sliced out of.
    this.buffer = Buffer.from(this.buffer)
    return frames
  }

  private byBoundary(delimiter: Buffer, keep: (frame: Buffer) => void): void {
    for (;;) {
      const start = this.buffer.indexOf(delimiter)
      if (start < 0) {
        // Keep a tail that could be the start of a boundary split across chunks.
        this.buffer = this.buffer.subarray(Math.max(0, this.buffer.length - delimiter.length))
        return
      }
      const headersAt = start + delimiter.length
      const headersEnd = this.buffer.indexOf(HEADER_END, headersAt)
      if (headersEnd < 0) {
        if (this.buffer.length - headersAt > MAX_HEADER_BYTES) {
          // Not a part header after all: look past this boundary for the next.
          this.buffer = this.buffer.subarray(headersAt)
          continue
        }
        this.buffer = this.buffer.subarray(start)
        return
      }

      const headers = this.buffer.toString('latin1', headersAt, headersEnd)
      const bodyAt = headersEnd + HEADER_END.length
      const declared = /^content-length:\s*(\d+)\s*$/im.exec(headers)

      if (declared) {
        const length = Number(declared[1])
        if (length > this.maxFrameBytes) {
          const available = this.buffer.length - bodyAt
          if (available >= length) {
            this.buffer = this.buffer.subarray(bodyAt + length)
            continue
          }
          this.skip = length - available
          this.buffer = Buffer.alloc(0)
          return
        }
        if (this.buffer.length < bodyAt + length) {
          this.buffer = this.buffer.subarray(start)
          return
        }
        keep(this.buffer.subarray(bodyAt, bodyAt + length))
        this.buffer = this.buffer.subarray(bodyAt + length)
        continue
      }

      const next = this.buffer.indexOf(delimiter, bodyAt)
      if (next < 0) {
        if (this.buffer.length - bodyAt > this.maxFrameBytes) {
          // Too big to be a frame: give up on it and wait for the next boundary.
          this.buffer = this.buffer.subarray(this.buffer.length - delimiter.length)
          return
        }
        this.buffer = this.buffer.subarray(start)
        return
      }
      let end = next
      if (this.buffer[end - 2] === 0x0d && this.buffer[end - 1] === 0x0a) end -= 2
      keep(this.buffer.subarray(bodyAt, Math.max(bodyAt, end)))
      this.buffer = this.buffer.subarray(next)
    }
  }

  private byMarkers(keep: (frame: Buffer) => void): void {
    for (;;) {
      const soi = this.buffer.indexOf(SOI)
      if (soi < 0) {
        this.buffer = this.buffer.subarray(Math.max(0, this.buffer.length - 1))
        return
      }
      const eoi = this.buffer.indexOf(EOI, soi + SOI.length)
      if (eoi < 0) {
        this.buffer =
          this.buffer.length - soi > this.maxFrameBytes
            ? this.buffer.subarray(this.buffer.length - 1)
            : this.buffer.subarray(soi)
        return
      }
      keep(this.buffer.subarray(soi, eoi + EOI.length))
      this.buffer = this.buffer.subarray(eoi + EOI.length)
    }
  }
}
