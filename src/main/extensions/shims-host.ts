/**
 * What the shim needs of the app: the stores, and the two things only the window layer can do.
 *
 * A module of its own because two files need this contract and neither may import the other:
 * `shims.ts` implements the shims, `shims-bookmarks.ts` is one of the parts it is assembled from.
 * Keeping the contract here is what keeps that split a tree instead of an import cycle.
 */
import type { Session } from 'electron'

import type { Bookmark } from '../bookmark-store'
import type { DownloadRecord } from '../download-store'
import type { Visit } from '../history-store'
import type { ProxySettings, TabGroupInfo, TabInfo } from '../../shared/types'
import type { ExtensionManager } from './manager'
import type { ClosedTab } from './sessions'
import type { LocalManifest } from './manifest'

export interface ShimsHost {
  session: Session
  manager: ExtensionManager
  /** `chrome.declarativeNetRequest`, when the session has an engine (the browsing one does). */
  dnr?: { call: (extensionId: string, method: string, args: unknown[]) => Promise<unknown> }
  bookmarks: () => readonly Bookmark[]
  addBookmark: (url: string, title: string) => Bookmark | null
  renameBookmark: (url: string, title: string) => Bookmark | null
  removeBookmark: (url: string) => boolean
  history: () => readonly Visit[]
  addVisit: (url: string) => void
  removeVisits: (match: (visit: Visit) => boolean) => number
  clearHistory: () => void
  closedTabs: () => readonly ClosedTab[]
  restoreClosed: (url: string) => void
  /** The tab strip. Absent in a session that never sees browser tabs. */
  tabs?: {
    forWebContents: (webContentsId: number) => TabInfo | null
    list: () => readonly TabInfo[]
    groups: () => TabGroupInfo[]
    visible: (groupId: string) => boolean
    createGroup: (name: string, color: string) => TabGroupInfo | null
    assignGroup: (webContentsIds: readonly number[], groupId: string | null) => boolean
    renameGroup: (id: string, name: string) => TabGroupInfo[]
    setGroupColor: (id: string, color: string) => TabGroupInfo[]
    setGroupCollapsed: (id: string, collapsed: boolean) => TabGroupInfo[]
  }
  proxy?: {
    get: () => ProxySettings
    set: (next: ProxySettings) => ProxySettings | null
  }
  downloads?: {
    list: () => readonly DownloadRecord[]
    get: (id: string) => DownloadRecord | undefined
    start: (url: string) => string | null
    pause: (id: string) => boolean
    resume: (id: string) => boolean
    cancel: (id: string) => boolean
    remove: (id: string) => boolean
  }
  /** The browser window's id, for chrome.windows references in query results. */
  windowId?: () => number
}

/** One request's caller: the extension id from the URL, and its manifest, already resolved. */
export interface Caller {
  extensionId: string
  manifest: LocalManifest
}
