'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { Loader2, Power, RefreshCw, Video, VideoOff } from 'lucide-react'
import type { CameraLinks } from '@pb/core'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import { openCamera, turnCameraOn } from '@/app/(app)/printers/camera-actions'
import { PrinterLight } from './printer-light'

/** Fetch new links this long before the old ones expire. */
const RENEW_BEFORE_MS = 30_000
/** One picture a second when the stream cannot play. */
const SNAPSHOT_INTERVAL_MS = 1_000
/** How long a printer takes to have a picture after being switched on. */
const START_SETTLE_MS = 3_000

type Problem = { kind: 'off' } | { kind: 'error'; message: string }

/**
 * A printer's live camera, relayed by the worker.
 *
 * Nothing is requested until someone asks to see it: a picture of the room
 * costs the printer a connection and the network a steady stream. The links
 * live in this component's state, so the page's auto-refresh re-renders it
 * without reconnecting; they are renewed quietly before they expire, which is
 * also when the server checks again that this person may still watch. A
 * hidden tab drops the stream and picks it up again when it is shown.
 *
 * Android's browsers cannot show an MJPEG stream in an image, and a stream
 * can fail where a single picture works; either way it falls back to fetching
 * a picture a second.
 */
export function PrinterCamera({
  hostId,
  printerName,
  canStart,
  canLight = false,
  startOpen = false,
  className,
}: {
  hostId: string
  printerName: string
  /** May switch the camera on (it writes to the printer). */
  canStart: boolean
  /** Has a chamber light this person may switch, shown beside the camera button. */
  canLight?: boolean
  /** Connect straight away, where looking is the point, as before starting a print. */
  startOpen?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(startOpen)
  const [links, setLinks] = useState<CameraLinks | null>(null)
  // Opened without the button (only ever in the browser, after a click), so
  // the Android check the button makes is made here.
  const [snapshots, setSnapshots] = useState(
    () => startOpen && typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent),
  )
  const [problem, setProblem] = useState<Problem | null>(null)
  const [visible, setVisible] = useState(true)
  const [starting, startTransition] = useTransition()

  // Fetch links when opened, and again whenever they are cleared to reconnect.
  useEffect(() => {
    if (!open || !visible || links || problem) return
    let cancelled = false
    void openCamera(hostId).then((result) => {
      if (cancelled) return
      if (result.ok) setLinks(result)
      else setProblem({ kind: 'error', message: result.error })
    })
    return () => {
      cancelled = true
    }
  }, [open, visible, links, problem, hostId])

  // Renew before they expire. The worker ends the stream at expiry.
  useEffect(() => {
    if (!open || !links) return
    const timer = setTimeout(
      () => {
        void openCamera(hostId).then((result) => {
          if (result.ok) setLinks(result)
          else {
            setLinks(null)
            setProblem({ kind: 'error', message: result.error })
          }
        })
      },
      Math.max(1_000, links.expires - Date.now() - RENEW_BEFORE_MS),
    )
    return () => clearTimeout(timer)
  }, [open, links, hostId])

  useEffect(() => {
    if (!open) return
    const onChange = () => setVisible(document.visibilityState === 'visible')
    onChange()
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [open])

  /** Works out why there is no picture, from what a single picture says. */
  const diagnose = useCallback(async (current: CameraLinks) => {
    const response = await fetch(current.snapshot, { cache: 'no-store' }).catch(() => null)
    if (!response) {
      setProblem({ kind: 'error', message: 'PrintBench could not be reached.' })
      return
    }
    await response.body?.cancel().catch(() => undefined)
    if (response.ok) {
      // A picture works where the stream did not: this browser cannot play it.
      setSnapshots(true)
    } else if (response.status === 503) {
      setProblem({ kind: 'off' })
    } else if (response.status === 403) {
      // Expired while the tab slept, say. New links decide.
      setLinks(null)
    } else {
      setProblem({ kind: 'error', message: 'The camera is not available.' })
    }
  }, [])

  const retry = () => {
    setProblem(null)
    setLinks(null)
  }

  const start = () =>
    startTransition(async () => {
      const result = await turnCameraOn(hostId)
      if (!result.ok) {
        setProblem({ kind: 'error', message: result.error })
        return
      }
      await new Promise((resolve) => setTimeout(resolve, START_SETTLE_MS))
      retry()
    })

  const light = canLight && <PrinterLight hostId={hostId} />

  if (!open) {
    return (
      <div className={cn('-ml-2 flex flex-wrap items-center gap-x-1 self-start', className)}>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setSnapshots(/android/i.test(navigator.userAgent))
            setProblem(null)
            setLinks(null)
            setOpen(true)
          }}
        >
          <Video />
          Show camera
        </Button>
        {light}
      </div>
    )
  }

  const watching = links && visible && !problem
  return (
    <div className={cn('space-y-2', className)}>
      <div
        className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-2)]"
        aria-live="polite"
      >
        {problem ? (
          <div className="flex flex-col items-center gap-2 px-4 text-center text-sm text-[var(--color-ink-muted)]">
            <VideoOff className="size-6 text-[var(--color-ink-faint)]" aria-hidden />
            <p>{problem.kind === 'off' ? 'Camera is off' : problem.message}</p>
            <div className="flex flex-wrap justify-center gap-2">
              {problem.kind === 'off' && canStart && (
                <Button size="sm" variant="secondary" onClick={start} disabled={starting}>
                  {starting ? <Loader2 className="animate-spin" /> : <Power />}
                  Turn camera on
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={retry} disabled={starting}>
                <RefreshCw />
                Try again
              </Button>
            </div>
          </div>
        ) : watching ? (
          snapshots ? (
            <SnapshotView
              url={links.snapshot}
              alt={`${printerName} camera`}
              onFailure={() => void diagnose(links)}
            />
          ) : (
            <StreamView
              url={links.stream}
              alt={`${printerName} camera`}
              onFailure={() => void diagnose(links)}
            />
          )
        ) : (
          <Loader2
            className="size-5 animate-spin text-[var(--color-ink-faint)]"
            aria-label="Connecting to the camera"
          />
        )}
      </div>
      <div className="-ml-2 flex flex-wrap items-center gap-x-1">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setOpen(false)
            setLinks(null)
          }}
        >
          <VideoOff />
          Hide camera
        </Button>
        {light}
      </div>
    </div>
  )
}

/** The MJPEG stream in an image, which every browser but Android's plays natively. */
function StreamView({ url, alt, onFailure }: { url: string; alt: string; onFailure: () => void }) {
  const ref = useRef<HTMLImageElement>(null)
  const alive = useRef(true)

  /*
   * The source is set and dropped here rather than rendered: dropping it is
   * what makes the browser close the connection, and an effect that removed
   * a rendered source would leave the image blank when it runs again.
   */
  useEffect(() => {
    const image = ref.current
    if (!image) return
    alive.current = true
    image.src = url
    return () => {
      alive.current = false
      image.removeAttribute('src')
    }
  }, [url])

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={ref}
      alt={alt}
      className="size-full object-contain"
      onError={() => {
        if (alive.current) onFailure()
      }}
    />
  )
}

/** A fresh picture every second, for browsers that cannot play the stream. */
function SnapshotView({
  url,
  alt,
  onFailure,
}: {
  url: string
  alt: string
  onFailure: () => void
}) {
  const [src, setSrc] = useState<string | null>(null)
  const shown = useRef<string | null>(null)
  const failure = useRef(onFailure)
  useEffect(() => {
    failure.current = onFailure
  })
  // Kept across renewed links so the picture stays up while the next one loads.
  useEffect(
    () => () => {
      if (shown.current) URL.revokeObjectURL(shown.current)
    },
    [],
  )

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = async () => {
      const response = await fetch(url, { cache: 'no-store' }).catch(() => null)
      if (stopped) return
      if (!response?.ok) {
        failure.current()
        return
      }
      const blob = await response.blob()
      if (stopped) return
      const previous = shown.current
      shown.current = URL.createObjectURL(blob)
      setSrc(shown.current)
      if (previous) URL.revokeObjectURL(previous)
      timer = setTimeout(() => void next(), SNAPSHOT_INTERVAL_MS)
    }
    void next()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [url])

  return src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} className="size-full object-contain" />
  ) : (
    <Loader2 className="size-5 animate-spin text-[var(--color-ink-faint)]" aria-hidden />
  )
}
