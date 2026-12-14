import type { Route } from 'next'
import type { Action } from '@pb/core/policy'

/**
 * What the sidebar, the command menu and the Settings tabs link to.
 *
 * A plain module, not part of nav.tsx: that one is a client component, and a
 * server layout importing data from a 'use client' file gets a reference to
 * it, not the array. The Settings layout reads SETTINGS_TABS on the server.
 */

export type NavIcon =
  | 'home'
  | 'library'
  | 'queue'
  | 'search'
  | 'boxes'
  | 'users'
  | 'people'
  | 'folder'
  | 'tags'
  | 'heart'
  | 'history'
  | 'drive'
  | 'cloud'
  | 'health'
  | 'printer'
  | 'printerAdmin'
  | 'spool'
  | 'settings'
  | 'upload'
  | 'backup'
  | 'billing'

export interface NavItemBase {
  label: string
  icon: NavIcon
  /** Hidden unless the signed-in user has this permission. */
  requires?: Action
  /**
   * What this item's count pill is counting, for screen readers. Lives with
   * the nav definition so NavLink itself stays generic.
   */
  countLabel?: string
  /** Lit for every page under this path, when that is not the href itself. */
  match?: string
}

/**
 * Discriminated so an unbuilt route cannot be linked to by accident: `soon`
 * entries take a plain string and only ever render as inert text, while real
 * entries take a typed Route that must exist.
 */
export type NavItem =
  (NavItemBase & { soon: true; href: string }) | (NavItemBase & { soon?: false; href: Route })

/** The two halves of the app the sidebar switches between. */
export type NavMode = 'library' | 'shop'

/** Above the switch: shared by both halves. */
export const NAV_HOME: NavItem[] = [{ href: '/', label: 'Dashboard', icon: 'home' }]

/**
 * The sidebar shows one half at a time: the library (finding and keeping
 * models) or the print shop (getting them printed). Each is short enough to
 * read at a glance, where the old three sections put printing in all three.
 *
 * Upload is not in the library list: it is an action, and the sidebar draws
 * it as a button above the list.
 */
export const NAV_MODES: {
  mode: NavMode
  label: string
  icon: NavIcon
  items: NavItem[]
}[] = [
  {
    mode: 'library',
    label: 'Library',
    icon: 'library',
    items: [
      { href: '/models', label: 'Models', icon: 'boxes' },
      { href: '/collections', label: 'Collections', icon: 'folder' },
      { href: '/creators', label: 'Creators', icon: 'users' },
      { href: '/tags', label: 'Tags', icon: 'tags' },
      { href: '/lists', label: 'Liked', icon: 'heart' },
    ],
  },
  {
    mode: 'shop',
    label: 'Print shop',
    icon: 'printer',
    items: [
      {
        href: '/queue',
        label: 'Print queue',
        icon: 'queue',
        requires: 'request:create',
        countLabel: 'still to print',
      },
      { href: '/printers', label: 'Printers', icon: 'printer', requires: 'model:view' },
      { href: '/filaments', label: 'Filaments', icon: 'spool', requires: 'filament:view' },
      { href: '/prints', label: 'Print history', icon: 'history' },
      { href: '/billing', label: 'Billing', icon: 'billing', requires: 'billing:manage' },
    ],
  },
]

export const NAV_UPLOAD: NavItem = {
  href: '/upload',
  label: 'Upload models',
  icon: 'upload',
  requires: 'file:upload',
}

/**
 * The pages for whoever runs the instance, as tabs of one Settings page. The
 * sidebar's Settings entry opens the first one the user may see; the tabs
 * offer the rest. A hidden tab is not authorization: each page checks again.
 */
export const SETTINGS_TABS: (NavItemBase & { href: Route })[] = [
  { href: '/admin/settings', label: 'General', icon: 'settings', requires: 'settings:manage' },
  { href: '/admin/libraries', label: 'Libraries', icon: 'drive', requires: 'library:manage' },
  { href: '/admin/storage', label: 'Storage', icon: 'cloud', requires: 'library:manage' },
  {
    href: '/admin/printers',
    label: 'Printers',
    icon: 'printerAdmin',
    requires: 'printhost:manage',
  },
  { href: '/admin/users', label: 'Users', icon: 'people', requires: 'user:manage' },
  { href: '/admin/backup', label: 'Backup', icon: 'backup', requires: 'instance:backup' },
  { href: '/admin/health', label: 'Diagnostics', icon: 'health', requires: 'library:manage' },
]

/** Every destination, grouped, for the command menu, which lists them all at once. */
export const NAV_SECTIONS: { title?: string; items: NavItem[] }[] = [
  { items: NAV_HOME },
  ...NAV_MODES.map((mode) => ({
    title: mode.label,
    items: mode.mode === 'library' ? [...mode.items, NAV_UPLOAD] : mode.items,
  })),
  {
    title: 'Settings',
    items: SETTINGS_TABS.map((tab) =>
      tab.href === '/admin/settings' ? { ...tab, label: 'System settings' } : tab,
    ),
  },
]

/**
 * Which half a page belongs to, or null for one in neither (the dashboard,
 * search, settings): those keep whichever half was showing.
 */
export function navModeFor(pathname: string): NavMode | null {
  for (const { mode, items } of NAV_MODES) {
    if (items.some((item) => isUnder(pathname, item.href))) return mode
  }
  return isUnder(pathname, NAV_UPLOAD.href) ? 'library' : null
}

/** A path segment match: "/prints" is not under "/printers", nor the reverse. */
export function isUnder(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`)
}
