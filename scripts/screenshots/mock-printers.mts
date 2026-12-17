/**
 * Stand-in printers for the screenshots, one HTTP server per printer, each
 * answering just the endpoints Layerlode reads (see core/services/
 * printer-status.ts and printer-camera.ts). The Prusa is deliberately not
 * served, so it shows as offline.
 */
import { createServer, type Server } from 'node:http'
import sharp from 'sharp'

export const MOCK_PORTS = { ender: 7101, kobra: 7102, prusa: 7103, voron: 7104 } as const

function json(body: unknown) {
  return { status: 200, type: 'application/json', body: JSON.stringify(body) }
}

function moonraker(statusObjects: Record<string, unknown>) {
  return json({
    result: { eventtime: 1, status: { webhooks: { state: 'ready' }, ...statusObjects } },
  })
}

const voron = moonraker({
  print_stats: {
    state: 'printing',
    filename: 'articulated-dragon.gcode',
    print_duration: 3_660,
    info: { current_layer: 84, total_layer: 200 },
  },
  display_status: { progress: 0.77 },
  virtual_sdcard: { progress: 0.77 },
  extruder: { temperature: 215.2, target: 215 },
  heater_bed: { temperature: 60.1, target: 60 },
})

const kobra = moonraker({
  print_stats: {
    state: 'paused',
    filename: 'desk-organizer.gcode',
    print_duration: 5_100,
    remain_time: 2_100,
    info: { current_layer: 142, total_layer: 200 },
  },
  display_status: { progress: 0.71 },
  extruder: { temperature: 180.4, target: 0 },
  heater_bed: { temperature: 58.2, target: 60 },
  mmu: {
    gate: 0,
    gate_status: [1, 1, 0, 1],
    gate_material: ['PLA', 'PETG', '', 'PLA'],
    gate_color: ['D62828', 'F2F2F2', '', '1D2433'],
    gate_filament_name: ['Lipstick Red', 'Signal White', '', 'Galaxy Black'],
  },
})

const ender = {
  status: 200,
  type: 'application/json',
  body: JSON.stringify({ state: 'Operational', job: { file: {} }, progress: {} }),
}

export async function startMockPrinters(cameraPng: Buffer): Promise<() => Promise<void>> {
  const frame = await sharp(cameraPng).jpeg({ quality: 80 }).toBuffer()
  let light = true
  const servers: Server[] = []

  const serve = (port: number, route: (method: string, url: string) => unknown) =>
    new Promise<void>((resolve) => {
      const server = createServer((req, res) => {
        const url = req.url ?? '/'
        if (url.startsWith('/api/camera/stream')) {
          res.writeHead(200, { 'content-type': 'multipart/x-mixed-replace; boundary=frame' })
          const send = () =>
            res.write(
              Buffer.concat([
                Buffer.from(
                  `--frame\r\ncontent-type: image/jpeg\r\ncontent-length: ${frame.length}\r\n\r\n`,
                ),
                frame,
                Buffer.from('\r\n'),
              ]),
            )
          send()
          const timer = setInterval(send, 500)
          req.on('close', () => clearInterval(timer))
          return
        }
        const answer = route(req.method ?? 'GET', url) as
          { status: number; type: string; body: string | Buffer } | undefined
        if (!answer) {
          res.writeHead(404).end()
          return
        }
        res.writeHead(answer.status, { 'content-type': answer.type }).end(answer.body)
      })
      server.listen(port, '127.0.0.1', () => resolve())
      servers.push(server)
    })

  await serve(MOCK_PORTS.voron, (_m, url) =>
    url.startsWith('/printer/objects/query') ? voron : undefined,
  )
  await serve(MOCK_PORTS.ender, (_m, url) => (url.startsWith('/api/job') ? ender : undefined))
  await serve(MOCK_PORTS.kobra, (method, url) => {
    if (url.startsWith('/printer/objects/query')) return kobra
    if (url.startsWith('/api/state')) return json({ light_on: light })
    if (url.startsWith('/api/light') && method === 'POST') {
      light = !light
      return json({ ok: true })
    }
    if (url.startsWith('/api/camera/snapshot'))
      return { status: 200, type: 'image/jpeg', body: frame }
    if (url.startsWith('/api/camera/start')) return json({ ok: true })
    return undefined
  })

  return async () => {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections()
            server.close(() => resolve())
          }),
      ),
    )
  }
}
