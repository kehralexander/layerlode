'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { Markdown } from '@/components/ui/markdown'
import { cn } from '@/lib/cn'

/**
 * A model's description, rendered as markdown and cut to a few lines with a
 * way to read the rest. The toggle only appears when there is more to read.
 *
 * Clamped by height rather than `line-clamp`: line-clamp only works on a single
 * block of inline text, and rendered markdown is several blocks.
 */
export function ClampedNotes({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [overflows, setOverflows] = useState(false)

  useLayoutEffect(() => {
    const element = ref.current
    if (element && !open) setOverflows(element.scrollHeight > element.clientHeight + 1)
  }, [text, open])

  return (
    <div>
      <div
        ref={ref}
        className={cn(
          'text-sm leading-relaxed text-[var(--color-ink-muted)]',
          // About six lines at text-sm / leading-relaxed.
          !open && 'max-h-[8.5rem] overflow-hidden',
        )}
      >
        <Markdown text={text} />
      </div>
      {(overflows || open) && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="mt-1 text-xs text-[var(--color-accent)] hover:underline"
        >
          {open ? 'Show less' : 'Read more'}
        </button>
      )}
    </div>
  )
}
