'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import type { Route } from 'next'
import { usePathname } from 'next/navigation'
import { Library, Menu, Printer, Upload, X } from 'lucide-react'
import { PrintBenchMark } from '@/components/brand/logo'
import type { Action, PolicyUser } from '@pb/core/policy'
import { can } from '@pb/core/policy'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import { NavLink, type NavCounts } from './nav'
import {
  NAV_HOME,
  NAV_MODES,
  NAV_UPLOAD,
  SETTINGS_TABS,
  isUnder,
  navModeFor,
  type NavItem,
  type NavMode,
} from './nav-items'
import { UserMenu } from './user-menu'
import { CommandTrigger } from './command-menu'

const MODE_KEY = 'pb.nav-mode'

function readMode(): NavMode | null {
  const stored = window.localStorage.getItem(MODE_KEY)
  return stored === 'library' || stored === 'shop' ? stored : null
}

/** Another tab switching halves is noticed here; this tab's own writes are re-read on render. */
function subscribeToStorage(onChange: () => void) {
  window.addEventListener('storage', onChange)
  return () => window.removeEventListener('storage', onChange)
}

export function Sidebar({
  user,
  siteName,
  counts = {},
}: {
  user: PolicyUser & { name: string; email: string }
  /** From settings, so an instance can be named for the shop it serves. */
  siteName: string
  /** Pill counts by href, read on the server so they are right on first paint. */
  counts?: NavCounts
}) {
  const [open, setOpen] = useState(false)
  const pathname = usePathname()

  // The nav is filtered by the same can() the server enforces with, so a link
  // is never shown for something the action would refuse.
  const allowed = (item: { requires?: Action }) => !item.requires || can(user, item.requires)
  const modes = NAV_MODES.map((mode) => ({ ...mode, items: mode.items.filter(allowed) })).filter(
    (mode) => mode.items.length > 0,
  )

  /*
   * The half showing follows the page: open the queue and the print shop is
   * there, whatever was showing before. A page in neither half (dashboard,
   * search, settings) keeps the last one, remembered across visits, so a trip
   * to the dashboard does not flip the list under you.
   */
  const fromPage = navModeFor(pathname)
  const remembered = useSyncExternalStore(subscribeToStorage, readMode, () => null)
  // A click on the switch holds only on the page it was made on.
  const [picked, setPicked] = useState<{ path: string; mode: NavMode } | null>(null)
  const mode =
    (picked?.path === pathname ? picked.mode : null) ?? fromPage ?? remembered ?? 'library'
  useEffect(() => {
    if (fromPage) window.localStorage.setItem(MODE_KEY, fromPage)
  }, [fromPage])
  function choose(next: NavMode) {
    setPicked({ path: pathname, mode: next })
    window.localStorage.setItem(MODE_KEY, next)
  }
  const shown = modes.find((candidate) => candidate.mode === mode) ?? modes[0]

  // Settings opens the first of its tabs this user may see; it is lit on any of them.
  const firstSettings = SETTINGS_TABS.find(allowed)
  const settings: NavItem | null = firstSettings
    ? { href: firstSettings.href, label: 'Settings', icon: 'settings', match: '/admin' }
    : null
  const upload = allowed(NAV_UPLOAD) ? NAV_UPLOAD : null

  return (
    <>
      {/* Mobile bar */}
      <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-3 py-2 lg:hidden">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => setOpen(true)}
          aria-label="Open navigation"
          className="[&_svg]:size-5"
        >
          <Menu />
        </Button>
        <Link href="/" className="flex items-center gap-2 font-semibold">
          <PrintBenchMark className="h-7 w-auto shrink-0" />
          {siteName}
        </Link>
        <div className="ml-auto">
          <UserMenu user={user} />
        </div>
      </div>

      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setOpen(false)}
          aria-hidden
        />
      )}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)] transition-transform lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-16 shrink-0 items-center gap-2 px-4">
          <Link href="/" className="flex min-w-0 items-center gap-2.5 font-semibold tracking-tight">
            <PrintBenchMark className="h-8 w-auto shrink-0" />
            <span className="truncate">{siteName}</span>
          </Link>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setOpen(false)}
            aria-label="Close navigation"
            className="ml-auto size-8 shrink-0 lg:hidden"
          >
            <X />
          </Button>
        </div>

        <div className="shrink-0 px-3 pb-3">
          <CommandTrigger />
        </div>

        <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto px-3 pb-2">
          <div className="space-y-0.5">
            {NAV_HOME.filter(allowed).map((item) => (
              <NavLink key={item.href} item={item} count={counts[item.href]} />
            ))}
          </div>

          {modes.length > 1 && (
            <div
              role="tablist"
              aria-label="Part of the app"
              className="mt-3 mb-2.5 flex gap-0.5 rounded-[var(--radius-control)] bg-[var(--color-surface-2)] p-[3px]"
            >
              {modes.map((candidate) => {
                const Icon = candidate.mode === 'library' ? Library : Printer
                const on = candidate.mode === shown?.mode
                return (
                  <button
                    key={candidate.mode}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => choose(candidate.mode)}
                    className={cn(
                      'flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-[13px] font-medium transition-colors',
                      on
                        ? 'bg-[var(--color-surface)] text-[var(--color-ink)] shadow-[0_1px_2px_rgb(0_0_0/0.25),0_0_0_1px_var(--color-border)]'
                        : 'text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]',
                    )}
                  >
                    <Icon className="size-4 shrink-0" />
                    {candidate.label}
                  </button>
                )
              })}
            </div>
          )}

          <div role="tabpanel" className={cn('space-y-0.5', modes.length <= 1 && 'mt-3')}>
            {shown?.mode === 'library' && upload && (
              <Link
                href={upload.href as Route}
                aria-current={isUnder(pathname, upload.href) ? 'page' : undefined}
                className="mb-2.5 flex items-center justify-center gap-2 rounded-[var(--radius-control)] bg-[var(--color-accent)] px-2.5 py-1.5 text-sm font-medium text-[var(--color-accent-ink)] transition-colors hover:bg-[var(--color-accent-hover)] aria-[current=page]:bg-[var(--color-accent-hover)]"
              >
                <Upload className="size-4 shrink-0" />
                {upload.label}
              </Link>
            )}
            {shown?.items.map((item) => (
              <NavLink key={item.href} item={item} count={counts[item.href]} />
            ))}
          </div>
        </nav>

        {settings && (
          <div className="shrink-0 border-t border-[var(--color-border)] px-3 py-2">
            <NavLink item={settings} />
          </div>
        )}

        <div className="hidden shrink-0 border-t border-[var(--color-border)] p-3 lg:block">
          <UserMenu user={user} />
        </div>
      </aside>
    </>
  )
}
