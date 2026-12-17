'use client'

import { Loader2, Play, Upload } from 'lucide-react'
import type { PlateState } from '@pb/core'
import { Button } from '@/components/ui/button'
import { LocalTime } from '@/components/ui/local-time'
import type { PlateQuestion } from '@/app/(app)/models/[publicId]/send-actions'
import { PrinterCamera } from './printer-camera'

/**
 * "Is the plate clear?", asked before a print starts on a printer whose plate
 * nobody has cleared since it last printed. The server asks; this answers.
 *
 * Shows the printer's camera straight away when it has one, so the answer is
 * a look at the plate rather than a guess from memory.
 */
export function PlateConfirm({
  question,
  pending,
  onConfirm,
  onUploadOnly,
  onCancel,
}: {
  question: PlateQuestion
  pending: boolean
  /** Says the plate is clear and starts the print. */
  onConfirm: () => void
  /** Sends the file without starting it, where that is an option. */
  onUploadOnly?: () => void
  onCancel: () => void
}) {
  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-medium">Is the plate on {question.printerName} clear?</p>
        <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
          <PlateNote state={question.state} since={question.since} always={question.always} />
        </p>
      </div>

      {question.camera && (
        <PrinterCamera
          hostId={question.hostId}
          printerName={question.printerName}
          canStart={question.camera.canStart}
          canLight={question.camera.canLight}
          startOpen
        />
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        {onUploadOnly && (
          <Button size="sm" variant="secondary" disabled={pending} onClick={onUploadOnly}>
            <Upload />
            Only upload
          </Button>
        )}
        <Button size="sm" disabled={pending} onClick={onConfirm}>
          {pending ? <Loader2 className="animate-spin" /> : <Play />}
          Plate is clear, start
        </Button>
      </div>
    </div>
  )
}

/** What is known about a printer's plate, in a sentence. */
export function PlateNote({
  state,
  since,
  always = false,
}: {
  state: PlateState
  since: string | null
  always?: boolean
}) {
  if (state === 'used') {
    return (
      <>
        It has printed since anyone last said the plate was clear
        {since && (
          <>
            {' '}
            (last seen <LocalTime value={since} />)
          </>
        )}
        .
      </>
    )
  }
  if (state === 'unknown') return <>Nobody has said yet whether its plate is clear.</>
  return always ? (
    <>This printer asks before every print.</>
  ) : (
    <>
      Clear
      {since && (
        <>
          {' '}
          since <LocalTime value={since} />
        </>
      )}
      .
    </>
  )
}
