/**
 * The data IPC families, assembled in one place.
 *
 * The sixth of six subsystems (#114). Everything here is about the records a profile accumulates and
 * the ways to read, count, export and erase them: activity, history, the three clear/undo channels,
 * bookmarks, sign-in cookies, the login verdict read from those cookies, local search, and the remote
 * access list that hands the same profile to another device.
 *
 * They are one subsystem because they share the profile's stores and the notion of a "clear": the
 * counts exist to price the clear, the undo exists to reverse it, and the pages that show the result
 * are the activity and downloads pages. None of them owns a page, a tab or the agent.
 *
 * `browser`, `browserFor`, `managerOfTab` and `broadcast` come from the shared face (`RootServices`).
 */

import type { ActivityRuntime } from '../../activity-runtime'
import type { ActivityStore } from '../../activity-store'
import type { BookmarkStore } from '../../bookmark-store'
import type { DownloadRecord, DownloadStore } from '../../download-store'
import type { ActivityEntry } from '../../activity-log'
import type { HistoryListRow } from '../../history-import'
import type { RemoteAccess } from '../../remote-access'
import type { SearchStore } from '../../search-store'
import type { SettingsStore } from '../../settings-store'
import type { SignIns } from '../../sign-ins'
import type { AgentHost } from '../../agent-host'
import type { UndoSnapshot } from '../../undo-snapshot'
import { registerActivityIpc } from '../activity'
import { registerBookmarksIpc } from '../bookmarks'
import { registerDataClearIpc } from '../data-clear'
import { registerDataCountsIpc } from '../data-counts'
import { registerDataUndoIpc } from '../data-undo'
import { registerHistoryIpc } from '../history'
import { registerLoginIpc } from '../login'
import { registerRemoteIpc } from '../remote'
import { registerSearchIpc } from '../search'
import { registerSignInsIpc } from '../signins'
import type { RootServices } from '../root-services'

/** The slice of the root's `ProfileStores` these families read and write. */
interface StoresSlice {
  bookmarks: BookmarkStore
  history: {
    count(): number
    clear(): void
    suggest(options: { query?: string; limit?: number }): unknown
  }
}

export interface DataDeps {
  /** The activity store, read per call: null until bootstrap has opened it. */
  readonly activity: () => ActivityStore | null
  /** The activity runtime: it holds derived state, so it is cleared with the store. */
  readonly activityRuntime: () => ActivityRuntime | null
  /** The active Profile's stores, resolved per call. */
  readonly currentStores: () => StoresSlice
  /** A Profile's stores by id. */
  readonly storesFor: (profileId: string) => StoresSlice
  /** The session a Profile uses; the root decides which partition that is. */
  readonly profileSessionFor: (profileId: string) => Electron.Session
  /** The active Profile's id, read per call. */
  readonly activeProfileId: () => string
  /** The display merge: the store's stream plus imported visits. */
  readonly historyListRows: (options: { query?: string; limit?: number }) => {
    rows: HistoryListRow[]
    total: number
    problems: readonly string[]
  }
  /** The root's durable bookmark write. */
  readonly mutateBookmarks: <T>(profileId: string, work: (store: BookmarkStore) => T) => T
  /** The download store, read per call. */
  readonly downloads: () => DownloadStore | null
  /** The downloads snapshot kept by the downloads clear. */
  readonly clearedDownloads: UndoSnapshot<DownloadRecord>
  /** The activity snapshot kept by the activity clear. */
  readonly clearedActivity: UndoSnapshot<ActivityEntry>
  /** Reloads an internal page by prefix (`aster://downloads`, `aster://activity`). */
  readonly reloadInternalPage: (prefix: string) => void
  /** The tracked sign-ins, read per call. */
  readonly signIns: () => SignIns | null
  /** The page session the split layout uses, read per call. */
  readonly webSession: () => Electron.Session | null
  /** The search store, read per call. */
  readonly search: () => SearchStore | null
  /** Settings, read per call: local search reconfigures the agent from it. */
  readonly settings: () => SettingsStore | null
  /** The agent, read per call: a provider change reconfigures it. */
  readonly agent: () => AgentHost | null
  /** Remote access, read per call. */
  readonly remote: () => RemoteAccess | null
}

export function assembleData(root: RootServices, deps: DataDeps): void {
  registerActivityIpc({ activity: deps.activity, browserFor: root.browserFor })
  registerHistoryIpc({ currentStores: deps.currentStores, historyListRows: deps.historyListRows })
  registerDataCountsIpc({
    profileSessionFor: deps.profileSessionFor,
    activeProfileId: deps.activeProfileId,
    currentStores: deps.currentStores,
    activity: deps.activity
  })
  registerDataClearIpc({
    profileSessionFor: deps.profileSessionFor,
    activeProfileId: deps.activeProfileId,
    storesFor: deps.storesFor,
    activity: deps.activity,
    activityRuntime: deps.activityRuntime
  })
  registerDataUndoIpc({
    downloads: deps.downloads,
    clearedDownloads: deps.clearedDownloads,
    clearedActivity: deps.clearedActivity,
    activity: deps.activity,
    reloadInternalPage: deps.reloadInternalPage
  })
  registerBookmarksIpc({
    currentStores: deps.currentStores,
    activeProfileId: deps.activeProfileId,
    mutateBookmarks: deps.mutateBookmarks,
    broadcast: root.broadcast,
    browserFor: root.browserFor
  })
  registerSignInsIpc({ signIns: deps.signIns })
  registerLoginIpc({ browser: () => root.browser, managerOfTab: root.managerOfTab, webSession: deps.webSession })
  registerSearchIpc({ search: deps.search, settings: deps.settings, agent: deps.agent })
  registerRemoteIpc({ remote: deps.remote })
}
