'use client'

import Link from 'next/link'
import type { Route } from 'next'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/cn'

export interface SectionTab {
  href: Route
  label: string
}

/**
 * A row of tabs across the top of a section whose pages are each a route:
 * Settings, and Diagnostics inside it.
 *
 * With `rootExact`, the first tab is the section root (`/admin/health` under
 * `/admin/health/logs`), so it only matches exactly.
 */
export function SectionTabs({
  tabs,
  label,
  rootExact = false,
  className,
}: {
  tabs: SectionTab[]
  label: string
  rootExact?: boolean
  className?: string
}) {
  const pathname = usePathname()
  const root = rootExact ? tabs[0]?.href : undefined

  return (
    <nav
      aria-label={label}
      className={cn(
        'mb-6 flex gap-1 overflow-x-auto border-b border-[var(--color-border)]',
        className,
      )}
    >
      {tabs.map((tab) => {
        const active = tab.href === root ? pathname === tab.href : pathname.startsWith(tab.href)
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              '-mb-px whitespace-nowrap border-b-2 px-2.5 py-2 text-sm transition-colors sm:px-3',
              active
                ? 'border-[var(--color-accent)] font-medium text-[var(--color-accent)]'
                : 'border-transparent text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]',
            )}
          >
            {tab.label}
          </Link>
        )
      })}
    </nav>
  )
}
