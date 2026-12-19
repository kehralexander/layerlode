'use client'

import { useCallback, useEffect, useState, useTransition } from 'react'
import { Loader2, Square, Wind } from 'lucide-react'
import type { AceDryer as Dryer, AceDryers, DryPreset } from '@pb/core'
import { DRY_LIMITS } from '@pb/core/dryer'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { formatDuration } from '@/lib/format'
import { readDryers, startDrying, stopDrying } from '@/app/(app)/printers/dryer-actions'

/** Remaining time and humidity move slowly; this is often enough to look live. */
const POLL_MS = 30_000
/** The printer takes a moment to report a run it has just been told about. */
const SETTLE_MS = 1_500

/**
 * The filament dryer in a printer's ACE: whether it is drying, how hot, for
 * how much longer, and how dry it is inside, with start and stop.
 *
 * Read by itself rather than with the printer's status, which the worker and
 * the dashboard share: only this card shows the dryer, so only this card asks.
 * Nothing renders until the printer says it has a dryer.
 */
export function AceDryer({ hostId, canControl }: { hostId: string; canControl: boolean }) {
  const [dryers, setDryers] = useState<AceDryers | null>(null)

  const refresh = useCallback(async () => {
    setDryers(await readDryers(hostId))
  }, [hostId])

  useEffect(() => {
    let cancelled = false
    const read = () => {
      if (document.visibilityState !== 'visible') return
      void readDryers(hostId).then((next) => {
        if (!cancelled) setDryers(next)
      })
    }
    read()
    const timer = setInterval(read, POLL_MS)
    document.addEventListener('visibilitychange', read)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [hostId])

  if (!dryers) return null
  const several = dryers.units.length > 1
  return (
    <div className="space-y-2">
      {dryers.units.map((unit) => (
        <DryerRow
          key={unit.id}
          hostId={hostId}
          unit={unit}
          title={several ? `ACE ${unit.id + 1} dryer` : 'ACE dryer'}
          presets={dryers.presets}
          canControl={canControl}
          onChanged={refresh}
        />
      ))}
    </div>
  )
}

function DryerRow({
  hostId,
  unit,
  title,
  presets,
  canControl,
  onChanged,
}: {
  hostId: string
  unit: Dryer
  title: string
  presets: DryPreset[]
  canControl: boolean
  onChanged: () => Promise<void>
}) {
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const run = (action: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    startTransition(async () => {
      const result = await action()
      if (!result.ok) {
        setError(result.error)
        return
      }
      setError(null)
      setChoosing(false)
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
      await onChanged()
    })

  const facts = [
    unit.drying
      ? [
          unit.targetC != null && `Drying at ${unit.targetC} °C`,
          unit.remainingMin != null && `${formatDuration(unit.remainingMin)} left`,
        ]
          .filter(Boolean)
          .join(' · ') || 'Drying'
      : 'Off',
    unit.drying && unit.currentC != null && `${Math.round(unit.currentC)} °C inside`,
    unit.humidityPct != null && `${Math.round(unit.humidityPct)} % humidity`,
  ].filter(Boolean)

  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Wind
            aria-hidden
            className={
              unit.drying
                ? 'size-4 shrink-0 text-[var(--color-accent)]'
                : 'size-4 shrink-0 text-[var(--color-ink-faint)]'
            }
          />
          <span>
            <span className="font-medium">{title} </span>
            <span className={unit.drying ? '' : 'text-[var(--color-ink-muted)]'}>
              {facts.join(' · ')}
            </span>
          </span>
        </span>
        {canControl && unit.drying && (
          <Button
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() => run(() => stopDrying(hostId, unit.id))}
          >
            {pending ? <Loader2 className="animate-spin" /> : <Square />}
            Stop drying
          </Button>
        )}
        {canControl && !unit.drying && !choosing && (
          <Button variant="secondary" size="sm" onClick={() => setChoosing(true)}>
            <Wind />
            Dry filament
          </Button>
        )}
      </div>
      {choosing && (
        <DryForm
          unit={unit}
          presets={presets}
          pending={pending}
          onCancel={() => {
            setChoosing(false)
            setError(null)
          }}
          onStart={(tempC, durationMin) =>
            run(() => startDrying(hostId, unit.id, tempC, durationMin))
          }
        />
      )}
      {error && (
        <p className="text-[var(--color-danger)]" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

/**
 * Temperature and time, filled in from a preset. The preset that suits what
 * is loaded comes first; changing either number afterwards is fine, the
 * preset only fills them in.
 */
function DryForm({
  unit,
  presets,
  pending,
  onCancel,
  onStart,
}: {
  unit: Dryer
  presets: DryPreset[]
  pending: boolean
  onCancel: () => void
  onStart: (tempC: number, durationMin: number) => void
}) {
  const initial = presets.find((preset) => preset.key === unit.suggested) ?? presets[0]
  const [preset, setPreset] = useState(initial?.key ?? '')
  const [tempC, setTempC] = useState(String(initial?.tempC ?? 45))
  const [hours, setHours] = useState(String(Math.floor((initial?.durationMin ?? 240) / 60)))
  const [minutes, setMinutes] = useState(String((initial?.durationMin ?? 240) % 60))

  const pick = (key: string) => {
    setPreset(key)
    const chosen = presets.find((candidate) => candidate.key === key)
    if (!chosen) return
    setTempC(String(chosen.tempC))
    setHours(String(Math.floor(chosen.durationMin / 60)))
    setMinutes(String(chosen.durationMin % 60))
  }

  const temp = Number(tempC)
  const duration = Number(hours) * 60 + Number(minutes)
  const valid =
    Number.isInteger(temp) &&
    temp >= DRY_LIMITS.minC &&
    temp <= DRY_LIMITS.maxC &&
    Number.isInteger(duration) &&
    duration >= DRY_LIMITS.minMin &&
    duration <= DRY_LIMITS.maxMin

  return (
    <form
      className="space-y-3 rounded-[var(--radius-control)] border border-[var(--color-border)] p-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (valid) onStart(temp, duration)
      }}
    >
      {presets.length > 0 && (
        <label className="block space-y-1">
          <span className="text-[var(--color-ink-muted)]">
            Preset
            {unit.materials.length > 0 && <> · loaded: {[...new Set(unit.materials)].join(', ')}</>}
          </span>
          <Select value={preset} onChange={(event) => pick(event.target.value)}>
            {presets.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label} · {option.tempC} °C · {formatDuration(option.durationMin)}
                {option.key === unit.suggested ? ' (suits what is loaded)' : ''}
              </option>
            ))}
          </Select>
        </label>
      )}
      <div className="grid grid-cols-3 gap-2">
        <label className="space-y-1">
          <span className="text-[var(--color-ink-muted)]">°C</span>
          <Input
            type="number"
            inputMode="numeric"
            min={DRY_LIMITS.minC}
            max={DRY_LIMITS.maxC}
            step={1}
            value={tempC}
            onChange={(event) => setTempC(event.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className="text-[var(--color-ink-muted)]">Hours</span>
          <Input
            type="number"
            inputMode="numeric"
            min={0}
            max={24}
            step={1}
            value={hours}
            onChange={(event) => setHours(event.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className="text-[var(--color-ink-muted)]">Minutes</span>
          <Input
            type="number"
            inputMode="numeric"
            min={0}
            max={59}
            step={1}
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
          />
        </label>
      </div>
      {!valid && (
        <p className="text-[var(--color-ink-muted)]">
          {DRY_LIMITS.minC}-{DRY_LIMITS.maxC} °C, for 10 minutes to 24 hours.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!valid || pending}>
          {pending ? <Loader2 className="animate-spin" /> : <Wind />}
          Start drying
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
