/**
 * The types an `aster://` page is given.
 *
 * One object, because the pages are otherwise pure: each page file turns a `URL` plus these values
 * into a `Response`, and nothing in it reaches for the composition root. That is what lets the route
 * table be a table - a row is a path and a function, not a closure over the process.
 *
 * The split between functions and getters is on purpose:
 *   - functions (`pageLanguage`, `storesFor`, `broadcast`, …) are the root's own lookups and helpers;
 *   - getters (`windows`, `settings`, `downloads`, …) return a *current* store or registry, because
 *     bootstrap fills them in after the protocol handler is installed. A page that captured the value
 *     at registration time would serve the null of that moment forever.
 */
import type { ActivityStore } from '../activity-store'
import type { BrowserManager } from '../browser-manager'
import type { DownloadStore } from '../download-store'
import type { FaviconStore } from '../favicon-store'
import type { MediaManager } from '../media-manager'
import type { PageLanguage } from '../../shared/page-copy'
import type { SelectionCards } from '../selection-cards'
import type { ActivityCommands } from '../activity-commands'
import type { ActivityEntry } from '../activity-log'
import type { ActivityNote, ActivityOverview, ActivityThread, ObserverStatus } from '../../shared/activity'
import type { QueuedSiteJob } from '../../shared/site-jobs'
import type { DownloadsCommands, DownloadsPageData } from '../downloads-commands'
import type { SettingsStore } from '../settings-store'
import type { ProviderConfig } from '../../shared/types'
import type { RankedVisit } from '../history-rank'
import type { HistoryListRow } from '../history-import'
import type { requestTranslation } from '../translate-request'
// The window factory's `WindowContext` is declared in `window/create.ts`; the pages need two of its
// fields, so this file keeps its own narrow view rather than importing the factory (that would be a cycle).
interface WindowSlice {
  readonly win: Electron.BrowserWindow
  readonly browser: BrowserManager
}

export interface StoreSlice {
  bookmarks: {
    list(): Array<{ url: string; title: string; addedAt: number }>
    query(text: string): Array<{ url: string; title: string; addedAt: number }>
    remove(url: string): boolean
  }
  history: {
    delete(id: string): boolean
    list(options: { limit: number }): Array<{ id: string; title: string; url: string; visitedAt: number }>
    clear(): void
  }
}

/**
 * The activity page's read face.
 *
 * Declared here rather than in the page so the type graph stays a tree: the page imports this file to
 * learn what it is given, so this file cannot import the page back (#110's gate failure, first try).
 */
export interface ActivityPageData {
  /** Up to 1000 rows: the page shows a window of them and says how many there are in total. */
  entries: () => readonly ActivityEntry[]
  overview: () => ActivityOverview | undefined
  threads: () => ActivityThread[] | undefined
  notes: () => ActivityNote[] | undefined
  observer: () => ObserverStatus | undefined
  siteJobs: () => QueuedSiteJob[]
}

export interface AsterPageDeps {
  /** The selection-card overlay, or null before the first window. */
  selectionCards: () => SelectionCards | null
  /** The settings store, or null before bootstrap has opened it. */
  settings: () => SettingsStore | null
  /** The activity store, or null before bootstrap has opened it. */
  activity: () => ActivityStore | null
  /** The download store, or null before bootstrap has opened it. */
  downloads: () => DownloadStore | null
  /** The media manager, or null before the first window exists. */
  mediaManager: () => MediaManager | null
  /** Site icons, or null before the app is ready. */
  favicons: () => FaviconStore | null
  /** Every live window, in focus order. */
  windows: () => { all(): Array<{ value: WindowSlice }> }
  /** The built renderer directory, for `aster://newtab/assets/...`. */
  rendererRoot: string
  /** The language every generated page is drawn in. */
  pageLanguage: () => PageLanguage
  /** The appearance font scale, from the settings store. */
  pageFontScale: () => number
  /** The active profile's id. */
  activeProfileId: () => string
  /** A profile's stores. */
  storesFor: (profileId: string) => StoreSlice
  /** Removes a bookmark through the same path the UI uses, announcing the undo. */
  mutateBookmarks: (profileId: string, mutate: (store: StoreSlice['bookmarks']) => boolean) => boolean
  /** The shell's one broadcast channel. */
  broadcast: (event: unknown) => void
  /** The history page's rows: the live store plus imported visits, deduplicated for display. */
  historyListRows: (options: { query?: string; limit?: number }, profileId: string) => {
    rows: HistoryListRow[]
    total: number
    problems: readonly string[]
  }
  /** The provider that can translate, or null when none is configured or ready. */
  translateProvider: () => ProviderConfig | null
  /** The models the translate page tries, in order; empty when the provider cannot translate. */
  translateModels: () => string[]
  /** One translation request, with the failure turned into a sentence rather than thrown. */
  requestTranslation: typeof requestTranslation
  /** The provider that can widen a recall search, or null when none is configured. */
  recallProvider: () => ProviderConfig | null
  /** History matches over the active profile, ranked. */
  historySuggest: (query: string, limit: number) => RankedVisit[]
  /** Terms the model offers for a wider recall search; empty when it did not answer. */
  widenRecallTerms: (provider: ProviderConfig, query: string) => Promise<string[]>
  /** The new-tab data blob: history counts, closed tabs and the font scale. */
  newtabBlob: () => {
    closed: unknown[]
    frequent: Array<{ url: string; title: string; visitCount: number }>
    language: string
    fontScale: number
  }
  /** Serves a file from the built renderer, refusing anything outside it. */
  serveBuiltFile: (root: string, pathname: string) => Response
  /** The one HTML escaper the root uses; passed in so the pages cannot drift from it. */
  escapeHtml: (value: string) => string
  /**
   * The activity page's read face: rows and the runtime's views, answered by the root.
   * Its writes live in `activityCommands`: the page names neither the store nor the runtime.
   */
  activityData: ActivityPageData
  /** The activity page's write face (clear / undo / retry / flush / exclude). */
  activityCommands: ActivityCommands
  /** The downloads page's read face: rows plus the media items a `?media=` link can name. */
  downloadsData: DownloadsPageData
  /** The downloads page's write face (forget / clear / reveal / open / cancel / media). */
  downloadsCommands: DownloadsCommands
  /** The appearance token block for a font scale (`pageTokens(pageFontScale())`). */
  pageTokens: (scale: number) => string
  /** The 404 page for an unknown internal address (still built in the composition root). */
  unknownInternalPage: (url: URL) => string
}

/** One row of the route table. */
export interface AsterRoute {
  /** `aster://<name>` and, for the same page, `<name>` as a path. `/assets` rows are prefixes. */
  readonly path: string
  readonly handle: (url: URL, deps: AsterPageDeps) => Response | Promise<Response>
  /** `/assets/...` is the only prefix route: everything under it is a built file. */
  readonly prefix?: boolean
  /** When set, the row only matches this host (`/assets` belongs to `aster://newtab`). */
  readonly host?: string
}
