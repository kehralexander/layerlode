// @contract core/kx-bridge
import { describe, expect, it } from 'vitest'
import type { PrintHostConfig } from './print-hosts'
import {
  aceDryers,
  dryPresets,
  readAceDryers,
  startAceDrying,
  stopAceDrying,
  suggestDryPreset,
} from './kx-bridge-dryer'

const kobra: PrintHostConfig = {
  id: 'h1',
  name: 'Kobra 4',
  protocol: 'kx-bridge',
  endpoint: 'http://kx-bridge:7126/',
  apiKey: 'secret-key',
}

const presets = {
  pla: { temp: 45, duration_sec: 14400 },
  pla_plus: { temp: 45, duration_sec: 14400 },
  petg: { temp: 50, duration_sec: 14400 },
  tpu: { temp: 55, duration_sec: 14400 },
  abs_asa: { temp: 45, duration_sec: 28800 },
  pa_pc: { temp: 55, duration_sec: 43200 },
  custom_1: { temp: 60, duration_sec: 7200, name: 'Silica gel' },
}

/** GET /api/state from a Kobra 4 with one ACE, drying mid-print (trimmed). */
const kobra4 = {
  printer_name: 'Anycubic Kobra 4',
  filament_mode: 'ace_direct',
  ace_units: [0],
  ace_drying: {
    status: 1,
    target_temp: 59,
    duration: 240,
    remain_time: 82,
    humidity: 8.0,
    current_temp: 60.0,
    units: [
      {
        id: 0,
        status: 1,
        target_temp: 59,
        duration: 240,
        remain_time: 82,
        humidity: 8.0,
        current_temp: 60.0,
      },
    ],
  },
  ace_dry_presets: presets,
  ams_slots: [
    { index: 0, box_id: 0, type: 'PETG', status: 5 },
    { index: 1, box_id: 0, type: 'PETG', status: 5 },
    { index: 2, box_id: 0, type: 'PLA Matte', status: 4 },
    { index: 3, box_id: 0, type: 'PETG', status: 5 },
  ],
}

/** The same fields from a Kobra X feeding from its toolhead: no ACE, no dryer. */
const kobraX = {
  printer_name: 'Anycubic Kobra X',
  filament_mode: 'toolhead',
  ace_units: [],
  ace_drying: { status: 0, target_temp: 0, duration: 0, remain_time: 0, humidity: null },
  ace_dry_presets: presets,
}

function fakeFetch(reply: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    return reply(url, init)
  }) as typeof fetch
  return { fetchImpl, calls }
}

describe('aceDryers', () => {
  it('reads a drying ACE', () => {
    expect(aceDryers(kobra4)?.units).toEqual([
      {
        id: 0,
        drying: true,
        targetC: 59,
        durationMin: 240,
        remainingMin: 82,
        currentC: 60,
        humidityPct: 8,
        materials: ['PETG', 'PETG', 'PLA Matte', 'PETG'],
        // PLA's preset, not PETG's: the PLA would soften at 50 °C.
        suggested: 'pla',
      },
    ])
  })

  it('has no dryer for a printer feeding from its toolhead', () => {
    expect(aceDryers(kobraX)).toBeNull()
    expect(aceDryers(null)).toBeNull()
  })

  it('reads an idle ACE that only fills the top-level fields', () => {
    const idle = {
      ...kobra4,
      ace_drying: { status: 0, target_temp: 0, duration: 0, remain_time: 0, humidity: 31 },
    }
    expect(aceDryers(idle)?.units[0]).toMatchObject({
      drying: false,
      targetC: null,
      remainingMin: null,
      humidityPct: 31,
    })
  })

  it('finds the units from their slots when the bridge does not list them', () => {
    const unlisted = {
      ...kobra4,
      ace_units: [],
      ace_drying: { status: 0 },
      ams_slots: [
        { index: 0, box_id: -1, type: 'PLA' },
        { index: 1, box_id: 1, type: 'TPU' },
      ],
    }
    expect(aceDryers(unlisted)?.units.map(({ id, suggested }) => [id, suggested])).toEqual([
      [1, 'tpu'],
    ])
  })
})

describe('dry presets', () => {
  it('names presets as the bridge does, with custom names kept', () => {
    expect(
      dryPresets(presets).map(({ label, tempC, durationMin }) => [label, tempC, durationMin]),
    ).toEqual([
      ['PLA', 45, 240],
      ['PLA+', 45, 240],
      ['PETG', 50, 240],
      ['TPU', 55, 240],
      ['ABS / ASA', 45, 480],
      ['PA / PC', 55, 720],
      ['Silica gel', 60, 120],
    ])
  })

  it.each([
    [['PETG'], 'petg'],
    [['PLA+', 'PLA Silk'], 'pla'],
    [['ASA'], 'abs_asa'],
    [['PA6-CF'], 'pa_pc'],
    [['PETG', 'TPU'], 'petg'],
    [['Wood'], null],
    [[], null],
  ])('suggests the preset for %j', (materials, expected) => {
    expect(suggestDryPreset(dryPresets(presets), materials)).toBe(expected)
  })
})

describe('working the dryer', () => {
  it('reads the dryer from the bridge state', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json(kobra4))
    expect((await readAceDryers(kobra, fetchImpl))?.units[0]?.drying).toBe(true)
    expect(calls[0]!.url).toBe('http://kx-bridge:7126/api/state')
  })

  it('starts and stops drying on the chosen ACE', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({ result: 'ok' }))
    expect(
      await startAceDrying(kobra, { aceId: 0, tempC: 50, durationMin: 240 }, fetchImpl),
    ).toEqual({ ok: true })
    expect(await stopAceDrying(kobra, 0, fetchImpl)).toEqual({ ok: true })
    expect(
      calls.map(({ url, init }) => [url, init?.method, JSON.parse(String(init?.body))]),
    ).toEqual([
      [
        'http://kx-bridge:7126/api/ace/dry',
        'POST',
        { action: 'start', ace_id: 0, target_temp: 50, duration: 240 },
      ],
      ['http://kx-bridge:7126/api/ace/dry', 'POST', { action: 'stop', ace_id: 0 }],
    ])
    expect(new Headers(calls[0]!.init?.headers).get('x-api-key')).toBe('secret-key')
  })

  it.each([
    [{ aceId: 0, tempC: 90, durationMin: 240 }, 'temperature'],
    [{ aceId: 0, tempC: 29, durationMin: 240 }, 'temperature'],
    [{ aceId: 0, tempC: 50, durationMin: 5 }, 'time'],
    [{ aceId: 0, tempC: 50, durationMin: 25 * 60 }, 'time'],
    [{ aceId: 4, tempC: 50, durationMin: 240 }, 'ACE'],
  ])('refuses %j without asking the printer', async (run, problem) => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json({}))
    expect(await startAceDrying(kobra, run, fetchImpl)).toMatchObject({
      ok: false,
      error: expect.stringContaining(problem),
    })
    expect(calls).toEqual([])
  })

  it('passes on a refusal the bridge answers with 200', async () => {
    const { fetchImpl } = fakeFetch(() => Response.json({ error: 'ACE not connected' }))
    expect(await stopAceDrying(kobra, 0, fetchImpl)).toEqual({
      ok: false,
      error: 'ACE not connected',
    })
  })

  it('leaves hosts without a dryer alone', async () => {
    const { fetchImpl, calls } = fakeFetch(() => Response.json(kobra4))
    const moonraker = { ...kobra, protocol: 'moonraker' as const }
    expect(await readAceDryers(moonraker, fetchImpl)).toBeNull()
    expect((await stopAceDrying(moonraker, 0, fetchImpl)).ok).toBe(false)
    expect(calls).toEqual([])
  })
})
