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
import type { ManagedRow } from './management'
import type { PermissionSet } from '../../shared/extension-permissions'
import type { ClosedTab } from './sessions'
import type { LocalManifest } from './manifest'

export interface ExtensionManagerLike {
  managedRows(): ManagedRow[]
  setEnabled(id: string, enabled: boolean): Promise<void>
  uninstall(id: string): Promise<void>
  granted(id: string): PermissionSet
  setGranted(id: string, granted: PermissionSet): void
}

export interface ShimsHost {
  session: Session
  manager: ExtensionManagerLike
  /** Ask the user for optional permissions; absent refuses. */
  askPermission?: (caller: Caller, missing: PermissionSet) => Promise<boolean>
  /** Where managed extension folders live, for writing optional grants into manifests. */
  extensionsFolder?: string
  /** chrome.sidePanel host; absent rejects as before. */
  sidePanel?: { call: (extensionId: string, method: string, args: unknown[]) => Promise<unknown> }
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
    get: (extensionId: string) => { value: Record<string, unknown>; levelOfControl: string }
    set: (extensionId: string, next: ProxySettings, scope: unknown) => boolean
    clear: (extensionId: string, scope: unknown) => boolean
  }
  downloads?: {
    list: () => readonly DownloadRecord[]
    get: (id: string) => DownloadRecord | undefined
    start: (url: string) => string | null
    pause: (id: string) => boolean
    resume: (id: string) => boolean
    cancel: (id: string) => boolean
    remove: (id: string) => boolean
    /** Mark a finished row's file as deleted after `downloads.removeFile`; the row stays in history. */
    markRemoved: (id: string) => boolean
  }
  /** The browser window's id, for chrome.windows references in query results. */
  windowId?: () => number
}

/** One request's caller: the extension id from the URL, and its manifest, already resolved. */
export interface Caller {
  extensionId: string
  manifest: LocalManifest
}
