// @contract worker/camera-relay
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  createServer,
  get,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { signCameraLinks, signToken, type PrintHostConfig } from '@pb/core'
import { createCameraRelay, type CameraRelay } from './camera'

/**
 * The camera relay, driven over HTTP against a stand-in KX-Bridge.
 *
 * What it promises: the bridge is asked once however many people watch, and
 * let go once they have gone; nobody without a link the web tier signed for
 * that printer gets a picture; a camera that is off says so; and a viewer
 * that cannot keep up loses frames instead of making the worker hold them.
 */

const SECRET = 'camera-relay-test-secret-0123456789'
const HOST = '6f1f8f6e-1b8c-4c1a-9a51-6f0b1d2c3e4f'
const OTHER = '0d6a2b5e-3c4d-4e5f-8a9b-0c1d2e3f4a5b'
const IDLE_MS = 150

/** SOI, filler, EOI. */
const frame = (size: number, fill = 0x55) =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(size, fill), Buffer.from([0xff, 0xd9])])

/** A KX-Bridge that serves one camera, and counts who is connected to it. */
class FakeBridge {
  server = createServer((request, response) => this.route(request, response))
  cameraOn = true
  frameSize = 2_000
  /** Stream connections ever opened, and still open. */
  opened = 0
  open = 0
  url = ''
  private timers = new Set<ReturnType<typeof setInterval>>()

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  stop() {
    for (const timer of this.timers) clearInterval(timer)
    this.server.closeAllConnections()
    this.server.close()
  }

  private route(request: IncomingMessage, response: ServerResponse) {
    if (request.headers['x-api-key'] !== 'bridge-key') {
      response.writeHead(401).end()
      return
    }
    if (!this.cameraOn) {
      response.writeHead(503, { 'content-type': 'text/plain' }).end('No camera URL known')
      return
    }
    if (request.url === '/api/camera/snapshot') {
      response.writeHead(200, { 'content-type': 'image/jpeg' }).end(frame(this.frameSize))
      return
    }
    if (request.url !== '/api/camera/stream') {
      response.writeHead(404).end()
      return
    }

    this.opened += 1
    this.open += 1
    response.writeHead(200, {
      'content-type': 'multipart/x-mixed-replace;boundary=kobraxframe',
    })
    let fill = 0
    const timer = setInterval(() => {
      // The bridge keeps up with the relay; it is the viewer that is slow.
      if (response.writableNeedDrain) return
      const jpeg = frame(this.frameSize, fill++ % 250)
      response.write(
        Buffer.concat([
          Buffer.from(
            `--kobraxframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
          ),
          jpeg,
          Buffer.from('\r\n'),
        ]),
      )
    }, 5)
    this.timers.add(timer)
    response.on('close', () => {
      clearInterval(timer)
      this.timers.delete(timer)
      this.open -= 1
    })
  }
}

const until = async (check: () => boolean, ms = 3_000) => {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** Opens a stream and resolves once `count` frames have arrived. */
async function watch(url: string, count = 1) {
  const controller = new AbortController()
  const response = await fetch(url, { signal: controller.signal })
  let seen = 0
  if (response.ok) {
    const reader = response.body!.getReader()
    const decoder = new TextDecoder('latin1')
    while (seen < count) {
      const { done, value } = await reader.read()
      if (done) break
      seen += decoder.decode(value).split('--printbenchframe').length - 1
    }
  }
  return { response, frames: seen, stop: () => controller.abort() }
}

describe('camera relay', () => {
  const bridge = new FakeBridge()
  let relay: CameraRelay
  let server: Server
  let base = ''

  beforeAll(async () => {
    await bridge.start()
    const host: PrintHostConfig = {
      id: HOST,
      name: 'Kobra X',
      protocol: 'kx-bridge',
      endpoint: bridge.url,
      apiKey: 'bridge-key',
    }
    relay = createCameraRelay({
      findHost: async (id) => (id === HOST ? host : null),
      secret: () => SECRET,
      idleMs: IDLE_MS,
    })
    server = createServer((request, response) => void relay.handle(request, response))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    relay.closeAll()
    await until(() => bridge.open === 0)
    bridge.cameraOn = true
    bridge.frameSize = 2_000
  })

  afterAll(() => {
    server.closeAllConnections()
    server.close()
    bridge.stop()
  })

  const links = (hostId = HOST) => {
    const signed = signCameraLinks(SECRET, hostId)
    return { stream: base + signed.stream, snapshot: base + signed.snapshot }
  }

  it('asks the bridge once for two viewers, and lets go after the last leaves', async () => {
    const before = bridge.opened
    const first = await watch(links().stream, 3)
    const second = await watch(links().stream, 3)

    expect(first.response.headers.get('content-type')).toContain('multipart/x-mixed-replace')
    expect([first.frames, second.frames]).toEqual([3, 3])
    expect(bridge.opened - before).toBe(1)
    expect(relay.stats()).toMatchObject({ upstreams: 1, viewers: 2 })

    first.stop()
    second.stop()
    await until(() => relay.stats().viewers === 0)
    // Still open for a moment, so a reload or a renewed link does not reconnect...
    expect(bridge.open).toBe(1)
    // ...and closed once nobody came back.
    await until(() => bridge.open === 0)
    expect(relay.stats().upstreams).toBe(0)
  })

  it('serves a snapshot', async () => {
    const response = await fetch(links().snapshot)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    expect((await response.arrayBuffer()).byteLength).toBe(2_004)
  })

  it.each([
    ['no token', (url: string) => url.replace(/token=[^&]+/, 'token=')],
    [
      'a tampered token',
      (url: string) => url.replace(/token=(.)/, (_, c: string) => `token=${c === '0' ? '1' : '0'}`),
    ],
    [
      'an extended expiry',
      (url: string) => url.replace(/expires=(\d+)/, (_, n) => `expires=${Number(n) + 60_000}`),
    ],
  ])('refuses a link with %s', async (_, edit) => {
    for (const url of [links().stream, links().snapshot]) {
      const response = await fetch(edit(url))
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: 'forbidden' })
    }
    expect(bridge.open).toBe(0)
  })

  it('refuses a link for another printer, an expired one, or one signed for something else', async () => {
    const forOther = links(OTHER).stream.replace(OTHER, HOST)
    const expired = signToken(SECRET, 'camera', HOST, -1_000)
    const download = signToken(SECRET, 'file', HOST, 60_000)
    const query = ({ token, expires }: { token: string; expires: number }) =>
      `${base}/api/camera/${HOST}/stream?expires=${expires}&token=${token}`

    for (const url of [forOther, query(expired), query(download)]) {
      expect((await fetch(url)).status).toBe(403)
    }
    expect(bridge.open).toBe(0)
  })

  it('says the camera is off when the bridge has no picture', async () => {
    bridge.cameraOn = false
    for (const url of [links().stream, links().snapshot]) {
      const response = await fetch(url)
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'camera-off' })
    }
    expect(relay.stats().upstreams).toBe(0)
  })

  it('ends a stream when its link expires', async () => {
    const { token, expires } = signToken(SECRET, 'camera', HOST, 400)
    const started = Date.now()
    const response = await fetch(
      `${base}/api/camera/${HOST}/stream?expires=${expires}&token=${token}`,
    )
    expect(response.status).toBe(200)
    // Reading to the end only returns because the relay ended it.
    await response.arrayBuffer()
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(relay.stats().viewers).toBe(0)
  })

  it('drops frames for a viewer that cannot keep up, instead of buffering them', async () => {
    bridge.frameSize = 256 * 1024
    const url = new URL(links().stream)
    // A viewer that never reads: everything sent to it backs up.
    const request = get(url, (response) => response.pause())
    try {
      await until(() => relay.stats().dropped > 50, 10_000)
      const { buffered } = relay.stats()
      // The frame on its way out and the newest one waiting, nothing more.
      expect(buffered).toBeLessThanOrEqual(3 * (bridge.frameSize + 200))
    } finally {
      request.destroy()
    }
  })
})
