'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { CheckCircle2, Loader2 } from 'lucide-react'
import type { PlateState } from '@pb/core'
import { Button } from '@/components/ui/button'
import { clearPlate } from '@/app/(app)/printers/actions'
import { LocalTime } from '@/components/ui/local-time'

/**
 * A printer's plate on its card: clear, or printed on since it was last
 * cleared, with the button to say it has been cleared at the machine.
 *
 * No button while it prints: the plate is not clear then, whatever anyone
 * says, and the printer watch marks it used again when the print ends anyway.
 */
export function PlateStatus({
  hostId,
  state,
  since,
  busy,
  canClear,
}: {
  hostId: string
  state: PlateState
  since: string | null
  busy: boolean
  /** May start prints, which is what saying the plate is clear allows. */
  canClear: boolean
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  if (busy) return null

  const clear = () =>
    startTransition(async () => {
      const result = await clearPlate(hostId)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setError(null)
      router.refresh()
    })

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span
        className={state === 'clear' ? 'text-[var(--color-ink-muted)]' : 'text-[var(--color-ink)]'}
      >
        <span className="font-medium">Plate </span>
        {state === 'clear' ? 'clear' : state === 'used' ? 'used' : 'not known to be clear'}
        {since && (
          <>
            {' '}
            since <LocalTime value={since} />
          </>
        )}
      </span>
      {state !== 'clear' && canClear && (
        <Button variant="secondary" size="sm" onClick={clear} disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
          Plate cleared
        </Button>
      )}
      {error && (
        <span className="text-[var(--color-danger)]" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}
