'use client'

import { Box, Camera, ImageIcon } from 'lucide-react'
import { cn } from '@/lib/cn'

export type GalleryKind = 'part' | 'image' | 'photo'

export interface GalleryItem {
  id: string
  kind: GalleryKind
  /** File name or caption, for the tooltip and the accessible name. */
  label: string
  /** A small picture; null shows the kind's icon instead. */
  thumbUrl: string | null
}

const GROUPS: { kind: GalleryKind; title: string; icon: typeof Box }[] = [
  { kind: 'part', title: 'Parts', icon: Box },
  { kind: 'image', title: 'Images', icon: ImageIcon },
  { kind: 'photo', title: 'Print photos', icon: Camera },
]

/**
 * Every picture a model has, as a row of thumbnails under its preview.
 *
 * Parts are the printable meshes and open in the 3D viewer; images and photos
 * are shown large in the same place. Grouped by kind, because "which part is
 * this" and "what did it look like printed" are different questions and the
 * answers should not be shuffled together.
 *
 * Presentational only: the model page and the share page each decide what a
 * pick does and which URLs the thumbnails come from, since the share page has
 * to go through its token and never shows photos.
 */
export function ThumbnailGallery({
  items,
  isActive,
  onSelect,
  className,
}: {
  items: readonly GalleryItem[]
  isActive: (id: string) => boolean
  onSelect: (id: string) => void
  className?: string
}) {
  // One picture is already the preview; a gallery of one is noise.
  if (items.length < 2) return null

  return (
    <div className={cn('space-y-3', className)}>
      {GROUPS.map(({ kind, title, icon: Icon }) => {
        const group = items.filter((item) => item.kind === kind)
        if (group.length === 0) return null
        return (
          <section key={kind} aria-label={title}>
            <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-[var(--color-ink-muted)]">
              <Icon className="size-3.5" aria-hidden />
              {title}
              <span className="text-[var(--color-ink-faint)]">{group.length}</span>
            </h3>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-1.5">
              {group.map((item) => {
                const active = isActive(item.id)
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(item.id)}
                      aria-pressed={active}
                      aria-label={`Show ${item.label.split('/').pop()}`}
                      title={item.label}
                      className={cn(
                        'flex aspect-square w-full items-center justify-center overflow-hidden rounded-[var(--radius-control)] border bg-[var(--color-surface-2)] transition-colors',
                        'focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]',
                        active
                          ? 'border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]'
                          : 'border-[var(--color-border)] hover:border-[var(--color-border-strong)]',
                      )}
                    >
                      {item.thumbUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={item.thumbUrl}
                          alt=""
                          loading="lazy"
                          className="size-full object-contain"
                        />
                      ) : (
                        <Icon className="size-5 text-[var(--color-ink-faint)]" aria-hidden />
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
