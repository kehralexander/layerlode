'use client'

import { createContext, useContext } from 'react'
import { cn } from '@/lib/cn'
import { Checkbox } from '@/components/ui/checkbox'

/**
 * Selection state shared by the models grid and its action bar.
 *
 * Kept beside the card rather than with the bar so the grid, which several
 * pages share, does not depend on one page's actions. Without a provider the
 * toggle renders nothing, so a grid outside the models page is unchanged.
 */

export interface Visible {
  publicId: string
  name: string
}

export interface SelectionState {
  selected: ReadonlySet<string>
  toggle: (publicId: string, extend: boolean) => void
}

export const SelectionContext = createContext<SelectionState | null>(null)

/** The checkbox laid over one card. Outside the card's link, so it never navigates. */
export function SelectToggle({ publicId, name }: Visible) {
  const state = useContext(SelectionContext)
  if (!state) return null
  const checked = state.selected.has(publicId)
  const any = state.selected.size > 0
  return (
    <>
      {checked && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-[var(--radius-card)] ring-2 ring-[var(--color-accent)]"
        />
      )}
      <label
        className={cn(
          'absolute top-2 left-2 flex size-8 cursor-pointer items-center justify-center rounded-[var(--radius-control)] bg-[var(--color-surface)]/90 shadow-sm backdrop-blur-sm transition-opacity',
          // Shown on hover or focus, always once anything is selected, and
          // always on touch screens, which have no hover to reveal it.
          any || checked
            ? 'opacity-100'
            : 'opacity-0 group-hover/select:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100',
        )}
      >
        <Checkbox
          checked={checked}
          aria-label={`Select ${name}`}
          onClick={(event) => state.toggle(publicId, event.shiftKey)}
          onChange={() => {}}
        />
      </label>
    </>
  )
}
