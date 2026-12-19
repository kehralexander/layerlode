import { DRY_LIMITS } from './dry-limits'
import { materialFamily } from './loaded-filament'
import {
  baseUrl,
  describeHttpError,
  describeNetworkError,
  isValidEndpoint,
  type PrintHostConfig,
  type PrintHostProtocol,
} from './print-hosts'

/**
 * The filament dryer in an Anycubic ACE, through KX-Bridge.
 *
 *   GET  /api/state     ace_units, ace_drying, ace_dry_presets, ams_slots
 *   POST /api/ace/dry   { action: 'start', ace_id, target_temp, duration }
 *                       { action: 'stop', ace_id }
 *
 * `duration` and `remain_time` are minutes. The bridge's own page holds the
 * temperature to 30-80 °C and the time to 10 minutes-24 hours, and so does
 * this. Its presets (PLA, PETG, ... and three custom ones) are edited on that
 * page and offered here as they are, so a dryer is set up the same way from
 * either side.
 *
 * Only a printer in an ACE filament mode has a dryer. The Kobra X's own
 * toolhead slots report the same fields, empty, and are not one.
 */

export interface AceDryer {
  /** The ACE unit, 0-based; the bridge's page calls it "ACE {id + 1}". */
  id: number
  drying: boolean
  /** Set while drying. */
  targetC: number | null
  /** The length of the current run, set while drying. */
  durationMin: number | null
  remainingMin: number | null
  /** What the ACE reads inside; the printer reports it while drying. */
  currentC: number | null
  humidityPct: number | null
  /** What its slots hold, as the printer reports it, for choosing a preset. */
  materials: string[]
  /** The preset that suits what is loaded, when one does. */
  suggested: string | null
}

export interface DryPreset {
  key: string
  label: string
  tempC: number
  durationMin: number
}

export interface AceDryers {
  units: AceDryer[]
  presets: DryPreset[]
}

export type DryerResult = { ok: true } | { ok: false; error: string }

export { DRY_LIMITS }

/** Whether this kind of host can have an ACE dryer Layerlode can work. */
export function hasDryer(protocol: PrintHostProtocol): boolean {
  return protocol === 'kx-bridge'
}

const PRESET_LABELS: Record<string, string> = {
  pla: 'PLA',
  pla_plus: 'PLA+',
  petg: 'PETG',
  tpu: 'TPU',
  abs_asa: 'ABS / ASA',
  pa_pc: 'PA / PC',
}

/** Which preset dries which material family, as the bridge names them. */
const PRESET_FOR_FAMILY: Record<string, string> = {
  PLA: 'pla',
  PETG: 'petg',
  PCTG: 'petg',
  TPU: 'tpu',
  ABS: 'abs_asa',
  ASA: 'abs_asa',
  PA: 'pa_pc',
  PC: 'pa_pc',
}

/** Nylons and polycarbonates come as PA6, PA12, PAHT, PC-ABS...; all dry as PA / PC. */
function presetFor(family: string): string | undefined {
  return PRESET_FOR_FAMILY[family] ?? (/^(PA|PC)/.test(family) ? 'pa_pc' : undefined)
}

/**
 * The dryers in a bridge's state, or null when the printer has none.
 *
 * Several ACEs report one block each under `ace_drying.units`; a single one
 * may only fill the top-level fields, which the bridge's page then uses for
 * every unit, and so does this.
 */
export function aceDryers(state: unknown): AceDryers | null {
  const s = record(state)
  if (s.filament_mode !== 'ace_direct' && s.filament_mode !== 'ace_hub') return null
  const drying = record(s.ace_drying)
  const reported = Array.isArray(drying.units) ? drying.units.map(record) : []
  const slots = Array.isArray(s.ams_slots) ? s.ams_slots.map(record) : []

  const ids = new Set<number>()
  for (const id of Array.isArray(s.ace_units) ? s.ace_units : []) if (isUnit(id)) ids.add(id)
  if (ids.size === 0) for (const unit of reported) if (isUnit(unit.id)) ids.add(unit.id)
  if (ids.size === 0) for (const slot of slots) if (isUnit(slot.box_id)) ids.add(slot.box_id)
  if (ids.size === 0) return null

  const presets = dryPresets(s.ace_dry_presets)
  const units = [...ids]
    .sort((a, b) => a - b)
    .map((id): AceDryer => {
      const unit = reported.find((candidate) => candidate.id === id) ?? drying
      const on = (number(unit.status) ?? 0) > 0
      const materials = slots
        .filter((slot) => slot.box_id === id && typeof slot.type === 'string' && slot.type.trim())
        .map((slot) => (slot.type as string).trim())
      return {
        id,
        drying: on,
        targetC: on ? positive(unit.target_temp) : null,
        durationMin: on ? positive(unit.duration) : null,
        remainingMin: on ? (number(unit.remain_time) ?? null) : null,
        currentC: number(unit.current_temp) ?? null,
        humidityPct: number(unit.humidity) ?? null,
        materials,
        suggested: suggestDryPreset(presets, materials),
      }
    })
  return { units, presets }
}

/** The bridge's presets in its own order, built-in ones first. */
export function dryPresets(raw: unknown): DryPreset[] {
  const presets: DryPreset[] = []
  for (const [key, value] of Object.entries(record(raw))) {
    const preset = record(value)
    const tempC = number(preset.temp)
    const seconds = number(preset.duration_sec)
    if (tempC == null || seconds == null) continue
    const name = typeof preset.name === 'string' && preset.name.trim() ? preset.name.trim() : null
    presets.push({
      key,
      label: name ?? PRESET_LABELS[key] ?? key,
      tempC: clamp(Math.round(tempC), DRY_LIMITS.minC, DRY_LIMITS.maxC),
      durationMin: clamp(Math.round(seconds / 60), DRY_LIMITS.minMin, DRY_LIMITS.maxMin),
    })
  }
  return presets
}

/**
 * The preset for what is loaded. With several materials it is the coolest
 * of theirs: everything in the ACE is heated together, and a PETG
 * temperature softens PLA where a PLA one only dries PETG more slowly.
 */
export function suggestDryPreset(presets: DryPreset[], materials: string[]): string | null {
  const wanted = new Set(
    materials.map((material) => presetFor(materialFamily(material))).filter(Boolean),
  )
  const matching = presets.filter((preset) => wanted.has(preset.key))
  matching.sort((a, b) => a.tempC - b.tempC || b.durationMin - a.durationMin)
  return matching[0]?.key ?? null
}

/** A status page polls this; the dryer should not hold the page up. */
const READ_TIMEOUT_MS = 5_000

/** The printer's dryers; null for another kind of host, one without an ACE, or no answer. */
export async function readAceDryers(
  host: PrintHostConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<AceDryers | null> {
  if (!hasDryer(host.protocol) || !isValidEndpoint(host.endpoint)) return null
  try {
    const response = await fetchImpl(`${baseUrl(host.endpoint)}/api/state`, {
      headers: { ...headersFor(host), accept: 'application/json' },
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      cache: 'no-store',
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      return null
    }
    return aceDryers(await response.json())
  } catch {
    return null
  }
}

/** Starts drying in one ACE, at a temperature for a time, both within DRY_LIMITS. */
export async function startAceDrying(
  host: PrintHostConfig,
  run: { aceId: number; tempC: number; durationMin: number },
  fetchImpl: typeof fetch = fetch,
): Promise<DryerResult> {
  const { aceId, tempC, durationMin } = run
  if (!Number.isInteger(tempC) || tempC < DRY_LIMITS.minC || tempC > DRY_LIMITS.maxC) {
    return {
      ok: false,
      error: `Pick a temperature from ${DRY_LIMITS.minC} to ${DRY_LIMITS.maxC} °C.`,
    }
  }
  if (
    !Number.isInteger(durationMin) ||
    durationMin < DRY_LIMITS.minMin ||
    durationMin > DRY_LIMITS.maxMin
  ) {
    return { ok: false, error: 'Pick a time from 10 minutes to 24 hours.' }
  }
  return send(
    host,
    { action: 'start', ace_id: aceId, target_temp: tempC, duration: durationMin },
    fetchImpl,
  )
}

export async function stopAceDrying(
  host: PrintHostConfig,
  aceId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<DryerResult> {
  return send(host, { action: 'stop', ace_id: aceId }, fetchImpl)
}

async function send(
  host: PrintHostConfig,
  body: { ace_id: number } & Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<DryerResult> {
  if (!hasDryer(host.protocol) || !isValidEndpoint(host.endpoint)) {
    return { ok: false, error: `${host.name} has no dryer Layerlode can work.` }
  }
  if (!isUnit(body.ace_id)) return { ok: false, error: 'There is no such ACE.' }
  try {
    const response = await fetchImpl(`${baseUrl(host.endpoint)}/api/ace/dry`, {
      method: 'POST',
      headers: { ...headersFor(host), 'content-type': 'application/json' },
      body: JSON.stringify(body),
      // The bridge waits for the printer to confirm.
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return { ok: false, error: await describeHttpError(response) }
    // The bridge answers a refused command with 200 and an error field.
    const reply = record(await response.json().catch(() => null))
    if (typeof reply.error === 'string' && reply.error) return { ok: false, error: reply.error }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: describeNetworkError(error, host.endpoint) }
  }
}

function headersFor(host: PrintHostConfig): Record<string, string> {
  return host.apiKey ? { 'x-api-key': host.apiKey } : {}
}

/** The bridge's page knows ACE 1 to 4. */
function isUnit(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function positive(value: unknown): number | null {
  const n = number(value)
  return n != null && n > 0 ? n : null
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}
