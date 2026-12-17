'use client'

import { useId } from 'react'
import { cn } from '@/lib/cn'

/**
 * The Layerlode mark.
 *
 * An "L" drawn as four parallel strokes, the way an extruder lays down a
 * perimeter and its shells: the layers the name is about. Each stroke steps
 * inward by GAP in both directions, so the corners stay concentric and the
 * lines stay parallel through the turn.
 *
 * The free ends stagger rather than line up square, so the mark fans out at
 * the top and the right instead of reading as a solid block.
 *
 * A client component only because the gradient needs an id unique per
 * instance (`useId` is a hook). Two marks on one page sharing an id would
 * both resolve to whichever was rendered first, so the second would break the
 * moment the first unmounted — a bug that only appears on a page nobody
 * tested with two logos.
 */

/**
 * Step between strokes.
 *
 * GAP is comfortably wider than STROKE so the negative space between the
 * shells stays legible: closed up, the four lines read as one thick mass and
 * the layer-line idea is lost, which is the whole point of the mark.
 */
const GAP = 12
const STROKE = 7

const STROKES = [0, 1, 2, 3].map((i) => {
  const stemX = 16 + i * GAP
  const footY = 116 - i * GAP
  // Inner strokes end earlier at both free ends, so the ends fan out.
  const topY = 12 + i * 6
  const footEndX = 95 - i * 6

  return `M${stemX},${topY} L${stemX},${footY} L${footEndX},${footY}`
})

export function LayerlodeMark({ className }: { className?: string }) {
  // Unique per instance: two marks on one page would otherwise share a
  // gradient id, and the second would silently reference the first.
  const gradientId = useId()

  return (
    <svg viewBox="0 0 107 128" fill="none" role="img" aria-label="Layerlode" className={className}>
      <defs>
        {/* Blue at the foot rising to teal at the bowl, as on the brand sheet. */}
        <linearGradient id={gradientId} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#1B7FDB" />
          <stop offset="100%" stopColor="#2BBF9C" />
        </linearGradient>
      </defs>

      {STROKES.map((d) => (
        <path
          key={d}
          d={d}
          stroke={`url(#${gradientId})`}
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  )
}

/**
 * Mark plus wordmark.
 *
 * "Layer" takes the surrounding ink colour so it works on either theme;
 * "lode" is fixed to the brand cyan, which is the one piece of colour the
 * identity keeps constant across the light and dark lockups.
 */
export function LayerlodeLogo({
  className,
  tagline = false,
}: {
  className?: string
  tagline?: boolean
}) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <LayerlodeMark className="h-[1.65em] w-auto shrink-0" />
      <span className="flex flex-col leading-none">
        <span className="text-[1.05em] font-semibold tracking-tight">
          Layer<span className="text-[var(--color-accent)]">lode</span>
        </span>
        {tagline && (
          <span className="mt-1 text-[0.5em] font-normal text-[var(--color-ink-muted)]">
            Your 3D printing workspace
          </span>
        )}
      </span>
    </span>
  )
}
