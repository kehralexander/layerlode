/**
 * Fills an empty, migrated database with the screenshot instance: an admin,
 * one scanned library, printers, spools, a print history and a queue.
 *
 * Goes through the core services where they exist, so the data is shaped the
 * way the app itself would have written it.
 */
import { sql } from 'drizzle-orm'
import {
  addModelToCollection,
  createCollection,
  createRequest,
  createSpool,
  encryptSecret,
  logPrint,
  markPlateCleared,
  toggleLike,
} from '@pb/core'
import type { Database } from '@pb/db'
import { JOB, JobQueue } from '@pb/jobs'
import { createThrowawayAccount } from '../lib/throwaway-account'
import { MOCK_PORTS } from './mock-printers.mts'

export const ADMIN = {
  name: 'Alex Morgan',
  email: 'alex@example.test',
  password: 'screenshots-only-password',
}

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

async function waitFor<T>(
  label: string,
  read: () => Promise<T | null | undefined | false>,
  ms = 180_000,
) {
  const until = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > until) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

export async function seed(db: Database, libraryPath: string): Promise<{ dragon: string }> {
  const existing = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM "user"`)
  if (existing.rows[0]!.n !== 0)
    throw new Error('Use an empty database: this one already has users.')

  const adminId = await createThrowawayAccount(db, ADMIN)
  await db.execute(sql`UPDATE "user" SET role = 'admin' WHERE id = ${adminId}`)
  const library = await db.execute<{ id: string }>(sql`
    INSERT INTO libraries (name, kind, backend, path, allow_writes, write_sidecar)
    VALUES ('Home', 'in_place', 'local', ${libraryPath}, false, false)
    RETURNING id`)
  const libraryId = library.rows[0]!.id

  const queue = new JobQueue()
  await queue.start()
  try {
    await queue.send(JOB.libraryScan, {
      libraryId,
      mode: 'deep',
      force: false,
      restoreSidecars: false,
    })
  } finally {
    await queue.stop()
  }
  await waitFor('the scan', async () => {
    const rows = await db.execute<{ status: string }>(
      sql`SELECT status FROM scan_runs WHERE library_id = ${libraryId} ORDER BY created_at DESC LIMIT 1`,
    )
    const status = rows.rows[0]?.status
    if (status === 'failed') throw new Error('The scan failed; see the worker output.')
    return status === 'succeeded'
  })
  await waitFor('every thumbnail', async () => {
    const rows = await db.execute<{ pending: number }>(sql`
      SELECT count(*)::int AS pending FROM model_files
      WHERE category = 'model' AND thumb_state = 'pending'`)
    return rows.rows[0]!.pending === 0
  })

  const models = await db.execute<{ id: string; name: string; public_id: string }>(
    sql`SELECT id, name, public_id FROM models`,
  )
  const model = (name: string) => {
    const row = models.rows.find((m) => m.name === name)
    if (!row)
      throw new Error(`No model named ${name}; found ${models.rows.map((m) => m.name).join(', ')}`)
    return row.id
  }

  // Collections and likes.
  const gifts = await createCollection(db, {
    name: 'Gifts',
    caption: 'For birthdays and the holidays',
  })
  for (const name of ['Articulated Dragon', 'King', 'Pawn', 'Rook', 'Bud Vase']) {
    await addModelToCollection(db, gifts.id, model(name))
  }
  const desk = await createCollection(db, { name: 'Desk setup' })
  for (const name of ['Desk Organizer', 'Pen Holder', 'Phone Stand', 'Headphone Hook']) {
    await addModelToCollection(db, desk.id, model(name))
  }
  for (const name of ['Articulated Dragon', 'Mushroom Lamp', 'Bud Vase']) {
    await toggleLike(db, adminId, model(name))
  }

  // Printers. The Prusa's port has nothing listening, so it reads as offline.
  const hosts: Record<string, string> = {}
  for (const [name, protocol, port, printerModel] of [
    ['Ender 3', 'octoprint', MOCK_PORTS.ender, 'Creality Ender-3'],
    ['Kobra X', 'kx-bridge', MOCK_PORTS.kobra, 'Anycubic Kobra X'],
    ['Prusa MK4', 'prusalink', MOCK_PORTS.prusa, 'Original Prusa MK4'],
    ['Voron 2.4', 'moonraker', MOCK_PORTS.voron, 'Voron 2.4'],
  ] as const) {
    const rows = await db.execute<{ id: string }>(sql`
      INSERT INTO print_hosts (name, protocol, endpoint, credentials, printer_model, watts, hourly_rate)
      VALUES (${name}, ${protocol}::print_host_protocol, ${`http://127.0.0.1:${port}`},
              ${protocol === 'octoprint' ? encryptSecret('screenshot-key') : null}, ${printerModel}, 120, 0.35)
      RETURNING id`)
    hosts[name] = rows.rows[0]!.id
  }
  await markPlateCleared(db, hosts['Ender 3']!, adminId)

  // Spools, then prints that draw from them.
  const spool = (input: Parameters<typeof createSpool>[1]) => createSpool(db, input, adminId)
  const black = await spool({
    filament: {
      name: 'Galaxy Black',
      brand: 'Prusament',
      material: 'PLA',
      colorName: 'Galaxy Black',
      colorHex: '#1d2433',
      nozzleTempC: 215,
      bedTempC: 60,
    },
    nominalWeightG: 1000,
    remainingG: 1000,
    location: 'Shelf A',
    purchaseCost: 24.99,
  })
  const red = await spool({
    filament: {
      name: 'Lipstick Red',
      brand: 'Prusament',
      material: 'PLA',
      colorName: 'Red',
      colorHex: '#d62828',
    },
    nominalWeightG: 1000,
    remainingG: 640,
    location: 'Dry box',
    purchaseCost: 24.99,
  })
  const white = await spool({
    filament: {
      name: 'Signal White',
      brand: 'Polymaker',
      material: 'PETG',
      colorName: 'White',
      colorHex: '#f2f2f2',
    },
    nominalWeightG: 1000,
    remainingG: 180,
    location: 'Shelf A',
    purchaseCost: 21.5,
  })
  const olive = await spool({
    filament: {
      name: 'Olive Green',
      brand: 'eSun',
      material: 'PLA+',
      colorName: 'Olive',
      colorHex: '#5e8c1f',
    },
    nominalWeightG: 1000,
    remainingG: 0,
    location: 'Shelf B',
    purchaseCost: 19.99,
  })
  await spool({
    filament: {
      name: 'Silk Gold',
      brand: 'Polymaker',
      material: 'PLA',
      colorName: 'Gold',
      colorHex: '#c9a227',
    },
    nominalWeightG: 750,
    remainingG: 520,
    location: 'Dry box',
    purchaseCost: 22.0,
  })
  void olive

  const now = Date.now()
  const prints: [
    string,
    string,
    string,
    'success' | 'failed' | 'partial',
    number,
    number,
    number,
  ][] = [
    // model, printer, spool, outcome, days ago, minutes, grams
    ['Articulated Dragon', 'Voron 2.4', black, 'success', 8, 412, 86],
    ['Desk Organizer', 'Kobra X', black, 'success', 7, 618, 210],
    ['Gridfinity Bin 2x3', 'Voron 2.4', white, 'failed', 6, 95, 22],
    ['Gridfinity Bin 2x3', 'Voron 2.4', white, 'success', 5, 180, 48],
    ['Plant Pot', 'Kobra X', red, 'success', 4, 260, 120],
    ['Headphone Hook', 'Ender 3', black, 'partial', 3, 30, 8],
    ['Cable Tidy', 'Voron 2.4', black, 'success', 2, 45, 12],
    ['King', 'Ender 3', black, 'success', 1, 140, 31],
  ]
  for (const [name, printer, spoolId, status, daysAgo, minutes, grams] of prints) {
    const startedAt = new Date(now - daysAgo * DAY - 10 * HOUR)
    await logPrint(db, {
      modelId: model(name),
      userId: adminId,
      printerName: printer,
      status,
      startedAt,
      finishedAt: new Date(startedAt.getTime() + minutes * 60_000),
      durationMin: minutes,
      filamentUsage: [{ spoolId, grams }],
      layerHeightMm: 0.2,
      nozzleMm: 0.4,
      rating: status === 'success' ? 5 : null,
      notes: status === 'failed' ? 'Lifted at the corner; more brim next time.' : null,
    })
  }

  // The queue.
  const requests: Parameters<typeof createRequest>[1][] = [
    {
      title: 'Something to hold the kitchen roll',
      requestedBy: 'Lea',
      priority: 'high',
      dueAt: new Date(now + 2 * DAY),
      notes: 'Under the cupboard, screws are fine',
    },
    {
      title: 'Articulated Dragon',
      modelId: model('Articulated Dragon'),
      requestedBy: 'Mia',
      quantity: 2,
      priority: 'high',
      estimatedMin: 412,
      dueAt: new Date(now + 3 * DAY),
      filaments: [
        { material: 'PLA', colorHex: '#d62828', colorName: 'Red', spoolId: red, grams: 86 },
      ],
    },
    { title: 'Cable clip x4', requestedBy: 'Jonas', quantity: 4, estimatedMin: null },
    {
      title: 'Gridfinity Bin 2x3',
      modelId: model('Gridfinity Bin 2x3'),
      requestedBy: 'Jonas',
      estimatedMin: 180,
      filaments: [
        { material: 'PETG', colorHex: '#f2f2f2', colorName: 'White', spoolId: white, grams: 48 },
      ],
    },
    {
      title: 'Chess set for the cabin',
      modelId: model('Pawn'),
      requestedBy: 'Lea',
      quantity: 16,
      estimatedMin: 35,
    },
    {
      title: 'Plant Pot',
      modelId: model('Plant Pot'),
      requestedBy: 'Mia',
      priority: 'low',
      estimatedMin: 260,
    },
  ]
  for (const request of requests) await createRequest(db, request, adminId)

  return { dragon: models.rows.find((m) => m.name === 'Articulated Dragon')!.public_id }
}
