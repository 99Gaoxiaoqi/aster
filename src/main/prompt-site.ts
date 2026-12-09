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
 * `request.references` is the second half of the same promise, so it is answered in the same place:
 * `agent/index.ts` writes each reference's url and title into the turn, and the panel does not only pass
 * the chips the person clicked - a `useEffect` in `agent-panel.tsx` seeds one for the page the composer
 * was opened on. Test measured a private tab's url surviving in `chats/*.json` that way after `site` was
 * already fixed. "The site is not written" and "the page is not written" are two claims; this module now
 * makes both true.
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

/** The part of a reference that can point at a tab. `title` and `url` are what get written down. */
export interface TabReference {
  tabId?: number
  title: string
  url: string
}

/**
 * References that name a private tab are dropped whole, never blanked.
 *
 * Dropping rather than emptying is the same decision as `undefined` over `''`: a reference with an
 * empty url is still a reference, and it still says a page was there. A reference with no `tabId` is
 * left alone - that is a url the person typed, not a page this window is showing.
 */
export function withoutPrivateReferences<T extends { tabId?: number }>(
  references: T[] | undefined,
  privateTabIds: ReadonlySet<number>
): T[] | undefined {
  if (references === undefined || references.length === 0) return references
  const kept = references.filter(
    (reference) => reference.tabId === undefined || !privateTabIds.has(reference.tabId)
  )
  if (kept.length === references.length) return references
  return kept.length === 0 ? undefined : kept
}
