'use client'

import { useEffect, useState, useTransition } from 'react'
import { Lightbulb, LightbulbOff, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { readLight, switchLight } from '@/app/(app)/printers/camera-actions'

/**
 * Switches a printer's chamber light, beside its camera: a camera in a dark
 * room shows nothing, and whoever is watching is the one who needs the light.
 *
 * The state is read once when shown and again when the tab comes back, rather
 * than with every page refresh, so the status page's polling costs the
 * printer nothing extra. Until it is known, or when the printer cannot say,
 * there is no control: a guess would offer the wrong switch.
 */
export function PrinterLight({ hostId }: { hostId: string }) {
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [switching, startTransition] = useTransition()

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      if (document.visibilityState !== 'visible') return
      void readLight(hostId).then((state) => {
        if (!cancelled) setOn(state)
      })
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [hostId])

  if (on === null) return null

  const toggle = () =>
    startTransition(async () => {
      const result = await switchLight(hostId, !on)
      if (result.ok) {
        setOn(!on)
        setError(null)
      } else setError(result.error)
    })

  return (
    <>
      <Button variant="ghost" size="sm" onClick={toggle} disabled={switching}>
        {switching ? <Loader2 className="animate-spin" /> : on ? <LightbulbOff /> : <Lightbulb />}
        {on ? 'Turn light off' : 'Turn light on'}
      </Button>
      {error && (
        <span className="text-xs text-[var(--color-danger)]" role="alert">
          {error}
        </span>
      )}
    </>
  )
}
