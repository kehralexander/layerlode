'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  Boxes,
  ClipboardList,
  Cloud,
  DatabaseBackup,
  Disc3,
  FolderTree,
  HardDrive,
  Heart,
  History,
  Home,
  Library,
  Printer,
  PrinterCheck,
  Search,
  Settings,
  Stethoscope,
  Tags,
  Upload,
  UserCog,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/cn'
import { isUnder, type NavIcon, type NavItem } from './nav-items'

const ICONS: Record<NavIcon, LucideIcon> = {
  home: Home,
  library: Library,
  queue: ClipboardList,
  search: Search,
  boxes: Boxes,
  users: Users,
  people: UserCog,
  folder: FolderTree,
  tags: Tags,
  heart: Heart,
  history: History,
  drive: HardDrive,
  cloud: Cloud,
  health: Stethoscope,
  printer: Printer,
  printerAdmin: PrinterCheck,
  spool: Disc3,
  settings: Settings,
  upload: Upload,
  backup: DatabaseBackup,
  billing: Wallet,
}

/**
 * Counts shown as a pill on a nav item, keyed by href.
 *
 * They are read on the server in the app layout and passed down, so the pill
 * is correct on first paint and no nav item fetches anything of its own.
 */
export type NavCounts = Partial<Record<string, number>>

export function NavLink({ item, count }: { item: NavItem; count?: number }) {
  const pathname = usePathname()
  const Icon = ICONS[item.icon]
  const active = isUnder(pathname, item.match ?? item.href)

  if (item.soon === true) {
    return (
      <span
        aria-disabled
        title="Coming in a later phase"
        className="flex cursor-not-allowed items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 py-1.5 text-sm text-[var(--color-ink-faint)] opacity-60"
      >
        <Icon className="size-4 shrink-0" />
        <span className="truncate">{item.label}</span>
        <span className="ml-auto text-[10px] uppercase tracking-wide">soon</span>
      </span>
    )
  }

  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 py-1.5 text-sm transition-colors',
        active
          ? 'bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]'
          : 'text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-ink)]',
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{item.label}</span>
      {/* Zero is not shown: an empty queue is the normal state, and a "0" pill
       * reads as something that needs attention. */}
      {count != null && count > 0 && (
        <>
          <span
            aria-hidden
            className={cn(
              'ml-auto shrink-0 rounded-full px-1.5 text-[11px] font-semibold leading-[18px] tabular-nums',
              active
                ? 'bg-[var(--color-accent)] text-[var(--color-surface)]'
                : 'bg-[var(--color-surface-2)] text-[var(--color-ink-muted)]',
            )}
          >
            {count > 99 ? '99+' : count}
          </span>
          <span className="sr-only">
            {count} {item.countLabel ?? 'items'}
          </span>
        </>
      )}
    </Link>
  )
}
