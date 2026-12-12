/**
 * What the new-tab page is allowed to know.
 *
 * `frequent` is counted here rather than in the page: the page gets one array and draws it. `closed` comes
 * from the manager's stack, which is filled at the only moment the url is still known - the close itself -
 * and lives in memory for one run on purpose: a persisted list would keep offering pages from last week.
 * Either list can be empty, and an empty list makes the model drop that block, which is the rule that a
 * block with nothing in it is not drawn.
 *
 * It was a nested function of `bootstrap` until #110: it reads the window registry, the stores and the
 * settings, and all three are handed in.
 */
import type { BrowserManager } from './browser-manager'
import type { SettingsStore } from './settings-store'

interface WindowSlice {
  readonly browser: BrowserManager
}

export interface NewtabBlobDeps {
  /** Every live window, in focus order. */
  windows: () => { regular(): Array<{ value: WindowSlice }> }
  /** One window's closed-tab stack: `{ url, title, private, profileId }`, newest first. */
  storesFor: (profileId: string) => {
    history: { list(options: { limit: number }): Array<{ url: string; title: string }> }
  }
  activeProfileId: () => string
  settings: () => SettingsStore | null
  pageFontScale: () => number
}

export function newtabBlob(deps: NewtabBlobDeps): {
  closed: unknown[]
  frequent: Array<{ url: string; title: string; visitCount: number }>
  language: string
  fontScale: number
} {
  const counts = new Map<string, { url: string; title: string; visitCount: number }>()
  const profileId = deps.activeProfileId()
  for (const visit of deps.storesFor(profileId).history.list({ limit: 500 })) {
    const seen = counts.get(visit.url)
    if (seen === undefined) counts.set(visit.url, { url: visit.url, title: visit.title || visit.url, visitCount: 1 })
    else seen.visitCount += 1
  }
  const frequent = [...counts.values()].sort((a, b) => b.visitCount - a.visitCount).slice(0, 8)
  // Private closes are left out, and so is another profile's: the new-tab page is shared with anyone
  // looking at this profile's window, and a url from a different one would leak that it was visited.
  return {
    closed: deps
      .windows()
      .regular()
      .flatMap((entry) => entry.value.browser.closedStackSnapshot())
      .filter((entry) => !entry.private && entry.profileId === profileId),
    frequent,
    language: deps.settings()?.getLanguage() ?? 'system',
    // The new-tab page loads the shell's stylesheet, whose fallback is 1. The page cannot read settings
    // itself (no preload), so the value travels with the blob it already fetches.
    fontScale: deps.pageFontScale()
  }
}
