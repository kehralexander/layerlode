// @contract core/printer-camera
import { describe, expect, it } from 'vitest'
import type { PrintHostConfig } from './print-hosts'
import {
  MjpegParser,
  cameraEndpoints,
  fetchCameraSnapshot,
  multipartBoundary,
  openCameraStream,
  readPrinterLight,
  setPrinterLight,
  startPrinterCamera,
} from './printer-camera'

/** A JPEG as far as anything here cares: SOI, some bytes, EOI. */
const jpeg = (fill: number, size = 32) =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(size, fill), Buffer.from([0xff, 0xd9])])

/** One part the way KX-Bridge writes it. */
const part = (frame: Buffer, boundary = 'kobraxframe', length = true) =>
  Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: image/jpeg\r\n` +
        (length ? `Content-Length: ${frame.length}\r\n` : '') +
        '\r\n',
    ),
    frame,
    Buffer.from('\r\n'),
  ])

/** Feeds `bytes` in pieces of `size` and collects every frame. */
function parse(parser: MjpegParser, bytes: Buffer, size: number): Buffer[] {
  const frames: Buffer[] = []
  for (let at = 0; at < bytes.length; at += size) {
    frames.push(...parser.push(bytes.subarray(at, at + size)))
  }
  return frames
}

const a = jpeg(0x11)
const b = jpeg(0x22, 300)
const c = jpeg(0x33)

describe('MjpegParser', () => {
  const stream = Buffer.concat([part(a), part(b), part(c)])

  it.each([1, 2, 7, 33, 64, stream.length])(
    'splits frames however the stream is chunked (%i bytes at a time)',
    (size) => {
      expect(parse(new MjpegParser('kobraxframe'), stream, size)).toEqual([a, b, c])
    },
  )

  it.each([1, 5, 50, 4096])(
    'cuts at the next boundary when a part has no Content-Length (%i bytes at a time)',
    (size) => {
      const bare = Buffer.concat([part(a, 'x', false), part(b, 'x', false), part(c, 'x', false)])
      // The last part has no boundary after it yet, so it is not complete.
      expect(parse(new MjpegParser('x'), bare, size)).toEqual([a, b])
    },
  )

  it.each([1, 9, 4096])(
    'falls back to JPEG markers with no boundary at all (%i bytes at a time)',
    (size) => {
      const raw = Buffer.concat([Buffer.from('junk'), a, Buffer.from('\r\n'), b, c])
      expect(parse(new MjpegParser(null), raw, size)).toEqual([a, b, c])
    },
  )

  it('skips a part larger than the cap without holding it, and carries on', () => {
    const huge = jpeg(0x44, 2000)
    const parser = new MjpegParser('kobraxframe', 1000)
    const frames = parse(parser, Buffer.concat([part(a), part(huge), part(c)]), 100)
    expect(frames).toEqual([a, c])
  })

  it('drops parts that are not pictures', () => {
    const text = Buffer.from('not a picture at all')
    const parser = new MjpegParser('kobraxframe')
    expect(parse(parser, Buffer.concat([part(text), part(a)]), 4096)).toEqual([a])
  })

  it('recovers from garbage between parts', () => {
    const noise = Buffer.alloc(10_000, 0x41)
    const parser = new MjpegParser('kobraxframe')
    expect(parse(parser, Buffer.concat([noise, part(a), noise, part(b)]), 512)).toEqual([a, b])
  })
})

describe('multipartBoundary', () => {
  it.each([
    ['multipart/x-mixed-replace;boundary=kobraxframe', 'kobraxframe'],
    ['multipart/x-mixed-replace; boundary="frame boundary"', 'frame boundary'],
    ['multipart/x-mixed-replace; boundary=--myboundary', 'myboundary'],
    ['image/jpeg', null],
    [null, null],
  ])('%s gives %s', (header, boundary) => {
    expect(multipartBoundary(header)).toBe(boundary)
  })
})

const kobra: PrintHostConfig = {
  id: 'h1',
  name: 'Kobra X',
  protocol: 'kx-bridge',
  endpoint: 'http://kx-bridge:7125/',
  apiKey: 'secret-key',
}

describe('cameraEndpoints', () => {
  it('finds a KX-Bridge camera under its endpoint', () => {
    expect(cameraEndpoints(kobra)).toEqual({
      stream: 'http://kx-bridge:7125/api/camera/stream',
      snapshot: 'http://kx-bridge:7125/api/camera/snapshot',
      start: 'http://kx-bridge:7125/api/camera/start',
    })
  })

  it.each([
    ['moonraker', 'http://voron.local'],
    ['octoprint', 'http://octopi.local'],
    ['prusalink', 'http://mk4.local'],
    // The endpoint becomes a request from the server: nothing but http(s).
    ['kx-bridge', 'file:///etc/passwd'],
    ['kx-bridge', 'not a url'],
  ] as const)('has no camera for %s at %s', (protocol, endpoint) => {
    expect(cameraEndpoints({ protocol, endpoint })).toBeNull()
  })
})

/** A fetch that records what it was asked and answers from `reply`. */
function fakeFetch(reply: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    return reply(url, init)
  }) as typeof fetch
  return { fetchImpl, calls }
}

const refused = (code: string) => () => {
  throw Object.assign(new TypeError('fetch failed'), { cause: { code } })
}

describe('reading the camera', () => {
  it('opens the stream with the API key and reports its boundary', async () => {
    const { fetchImpl, calls } = fakeFetch(
      () =>
        new Response(part(a), {
          headers: { 'content-type': 'multipart/x-mixed-replace;boundary=kobraxframe' },
        }),
    )
    const result = await openCameraStream(kobra, { fetchImpl })
    expect(result.ok && result.boundary).toBe('kobraxframe')
    expect(calls[0]!.url).toBe('http://kx-bridge:7125/api/camera/stream')
    expect(new Headers(calls[0]!.init?.headers).get('x-api-key')).toBe('secret-key')
  })

  it.each([
    [503, 'off'],
    [401, 'refused'],
    [403, 'refused'],
    [500, 'unreachable'],
  ])('maps a %i answer to %s', async (status, reason) => {
    const { fetchImpl } = fakeFetch(() => new Response('No camera URL known', { status }))
    const stream = await openCameraStream(kobra, { fetchImpl })
    const snapshot = await fetchCameraSnapshot(kobra, { fetchImpl })
    expect(stream).toMatchObject({ ok: false, reason })
    expect(snapshot).toMatchObject({ ok: false, reason })
  })

  it('says why when the bridge cannot be reached', async () => {
    const { fetchImpl } = fakeFetch(refused('ECONNREFUSED'))
    expect(await openCameraStream(kobra, { fetchImpl })).toMatchObject({
      ok: false,
      reason: 'unreachable',
      error: expect.stringContaining('refused the connection'),
    })
  })

  it('returns a snapshot only if it is a picture', async () => {
    const good = fakeFetch(() => new Response(a, { headers: { 'content-type': 'image/jpeg' } }))
    expect(await fetchCameraSnapshot(kobra, { fetchImpl: good.fetchImpl })).toEqual({
      ok: true,
      jpeg: a,
    })
    const html = fakeFetch(() => new Response('<html>login</html>'))
    expect(await fetchCameraSnapshot(kobra, { fetchImpl: html.fetchImpl })).toMatchObject({
      ok: false,
      reason: 'unreachable',
    })
  })

  it('asks nothing of a host without a camera', async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response(a))
    const moonraker = { ...kobra, protocol: 'moonraker' as const }
    expect(await openCameraStream(moonraker, { fetchImpl })).toMatchObject({
      ok: false,
      reason: 'unsupported',
    })
    expect((await startPrinterCamera(moonraker, fetchImpl)).ok).toBe(false)
    expect(calls).toEqual([])
  })
})

describe('startPrinterCamera', () => {
  it('posts to the bridge with the API key', async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      Response.json({ result: 'ok', state: 'pushStarted' }),
    )
    expect(await startPrinterCamera(kobra, fetchImpl)).toEqual({ ok: true })
    expect(calls.map(({ url, init }) => [url, init?.method])).toEqual([
      ['http://kx-bridge:7125/api/camera/start', 'POST'],
    ])
    expect(new Headers(calls[0]!.init?.headers).get('x-api-key')).toBe('secret-key')
  })

  it('reports a refusal', async () => {
    const { fetchImpl } = fakeFetch(() => new Response('', { status: 403 }))
    expect(await startPrinterCamera(kobra, fetchImpl)).toEqual({
      ok: false,
      error: 'The printer rejected the API key.',
    })
  })
})

describe('the chamber light', () => {
  it('switches the light through the bridge with the API key', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({ result: 'ok' }))
    expect(await setPrinterLight(kobra, false, fetchImpl)).toEqual({ ok: true })
    expect(calls.map(({ url, init }) => [url, init?.method, init?.body])).toEqual([
      ['http://kx-bridge:7125/api/light', 'POST', JSON.stringify({ on: false })],
    ])
    expect(new Headers(calls[0]!.init?.headers).get('x-api-key')).toBe('secret-key')
  })

  it('says why the light could not be switched', async () => {
    const rejected = fakeFetch(() => new Response('', { status: 403 }))
    expect(await setPrinterLight(kobra, true, rejected.fetchImpl)).toEqual({
      ok: false,
      error: 'The printer rejected the API key.',
    })
    const gone = fakeFetch(refused('ECONNREFUSED'))
    expect(await setPrinterLight(kobra, true, gone.fetchImpl)).toMatchObject({
      ok: false,
      error: expect.stringContaining('refused the connection'),
    })
  })

  it.each([
    ['on', () => Response.json({ light_on: true, light_brightness: 80 }), true],
    ['off', () => Response.json({ light_on: false }), false],
    // An older bridge without the field: unknown, not off.
    ['not reported', () => Response.json({ print_state: 'standby' }), null],
    ['an error page', () => new Response('<html></html>', { status: 500 }), null],
    ['unreachable', refused('ECONNREFUSED'), null],
  ])('reads the light as %s', async (_case, reply, expected) => {
    const { fetchImpl, calls } = fakeFetch(reply)
    expect(await readPrinterLight(kobra, fetchImpl)).toBe(expected)
    expect(calls[0]!.url).toBe('http://kx-bridge:7125/api/state')
  })

  it('leaves hosts without a light alone', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({ light_on: true }))
    const moonraker = { ...kobra, protocol: 'moonraker' as const }
    expect(await readPrinterLight(moonraker, fetchImpl)).toBeNull()
    expect((await setPrinterLight(moonraker, true, fetchImpl)).ok).toBe(false)
    expect(calls).toEqual([])
  })
})
