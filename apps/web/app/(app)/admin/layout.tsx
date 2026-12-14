import { can } from '@pb/core'
import { getSessionUser } from '@pb/auth'
import { SETTINGS_TABS } from '@/components/shell/nav-items'
import { SectionTabs } from '@/components/shell/section-tabs'

/**
 * Settings: every page for whoever runs the instance, as tabs of one place.
 * The sidebar has a single Settings entry instead of a section of seven, so
 * the everyday pages are not pushed below the fold by ones opened monthly.
 *
 * Each tab is offered only to someone who may open it; the pages check again
 * themselves, because a hidden tab is not authorization.
 */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser()
  const subject = { id: user?.id ?? '', role: user?.role ?? null, banned: user?.banned ?? false }
  const tabs = SETTINGS_TABS.filter((tab) => !tab.requires || can(subject, tab.requires)).map(
    ({ href, label }) => ({ href, label }),
  )

  return (
    <>
      {tabs.length > 1 && <SectionTabs tabs={tabs} label="Settings" />}
      {children}
    </>
  )
}
