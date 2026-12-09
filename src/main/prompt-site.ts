/**
 * The site a prompt is filed under: the hostname of the page the person was looking at.
 *
 * This is the one place that decides whether that hostname leaves the window. It is written into
 * `chats/<id>.json` by `persistChat()` and fed to site learning, so a private page that took this
 * path would keep its name on disk after the window closed - the opposite of what the window
 * promised. The test is `private`, which is true for every tab of a private window (that window's
 * manager sets `defaultPrivate`) as well as for a private tab inside a regular one; both promise
 * the same thing, so both answer the same way here.
 *
 * One record, one answer: both the private flag and the hostname come from the same `TabInfo`, so they
 * cannot disagree. Reading the url separately from `webContentsOf(id).getURL()` would let the tab and
 * the page it is on be two different moments - "this is not private" from the record and "this is the
 * new host" from the view. The manager keeps `record.url` current on every navigation, which is the
 * fact the tab list already shows, so nothing is lost by not asking the view.
 *
 * An unknown tab answers `undefined` too. Not recording a site is always safe; guessing one from a
 * stale id is not.
 *
 * Not covered here, and known to leak: `request.references`. `agent/index.ts` writes each reference's
 * url and title into the turn, and the panel does not only pass the chips the person clicked - a
 * `useEffect` in `agent-panel.tsx` seeds one for the page the composer was opened on. Test measured a
 * private tab's url surviving in `chats/*.json` exactly that way after `site` was fixed. Recorded here
 * because "the site is not written" is not the same claim as "the page is not written", and the second
 * one is still open (`#52`, message 5d1ad7f1).
 */
import type { TabInfo } from '../shared/types'

/** `undefined` means "record nothing" - not "record an empty site". */
export function siteOfTab(tab: Pick<TabInfo, 'private' | 'url'> | undefined): string | undefined {
  if (tab === undefined || tab.private === true) return undefined
  try {
    return new URL(tab.url).hostname.replace(/^www\./, '') || undefined
  } catch {
    return undefined
  }
}
