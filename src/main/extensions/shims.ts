/**
 * The five Chrome APIs Electron does not provide, answered by Aster's own data: bookmarks, history,
 * topSites, sessions and management.
 *
 * Why a shim rather than the library's stubs: Electron's extension engine has no bookmark or history
 * store to answer from, and a stub that resolves with `[]` makes an extension look broken instead of
 * unsupported. These APIs are what bookmark syncers, history tools and session managers are built on,
 * so they are answered from the same stores the rest of the app reads.
 *
 * Security rules, both enforced here rather than trusted from the preload:
 *   1. The caller must be an extension context (`chrome-extension://<id>`), and
 *   2. it must declare the permission its method belongs to.
 * The preload only defines an API when the manifest declares it, but that gate runs in a context the
 * extension's own code shares; main checks the manifest again.
 *
 * Events go to the extension's running service worker or its pages, and a stopped worker is started
 * first: a bookmark event nobody receives is the same as no event, and an extension that syncs on
 * `onCreated` depends on the wake-up.
 */
import {
  app,
  ipcMain,
  shell,
  webContents as allWebContents,
  type IpcMainInvokeEvent,
  type Session,
  type WebContents
} from 'electron'

import { CRX_EVENT, CRX_INVOKE, METHOD_PERMISSION, type CrxEvent } from '../../shared/extensions'
import type { Bookmark } from '../bookmark-store'
import type { DownloadRecord } from '../download-store'
import type { Visit } from '../history-store'
import type { TabGroupInfo, TabInfo } from '../../shared/types'
import { DEFAULT_GROUP_COLOR } from '../../shared/user-groups'
import type { ProxySettings } from '../../shared/types'

import {
  bookmarkEvents,
  bookmarkId,
  chromeChildren,
  chromeNode,
  chromeTree,
  createBookmarkInput,
  isRootId,
  recentBookmarks,
  searchBookmarks,
  urlOfId
} from './bookmarks'
import { searchHistory, topSites, visitItems } from './history'
import { extensionInfo, managementEvents, type ManagedRow } from './management'
import type { ExtensionManager } from './manager'
import type { LocalManifest } from './manifest'
import { recentlyClosed, closedTabOf, type ClosedTab } from './sessions'
import { OffscreenDocuments } from './offscreen'
import { PROXY_DEFAULTS } from '../proxy'
import { proxyConfigOf, proxySettingsOf } from './chrome-proxy'
import { launchWebAuthFlow } from './web-auth'

/** What the shim needs of the app: the stores, and the two things only the window layer can do. */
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

interface Caller {
  extensionId: string
  manifest: LocalManifest
}

const CALLER_PATTERN = /^chrome-extension:\/\/([a-p]{32})\//

const belongsTo = (url: string, extensionId: string): boolean =>
  url.startsWith(`chrome-extension://${extensionId}/`)

/** One or many Chrome tab ids, deduplicated: the API accepts both spellings. */
const uniqueIds = (value: number | number[] | undefined): number[] => {
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value]
  const out: number[] = []
  for (const id of list) {
    if (Number.isInteger(id) && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * Chrome's tab-group ids are numbers; Aster's are `g<n>` strings that the tab strip persists.
 * The numeric form is what extensions store and pass back, so it has to be stable across a restart;
 * a restored group keeps `g<n>`, and the fallback hash is only for a hand-edited session file.
 */
const apiGroupId = (id: string): number => {
  const numbered = /^g(\d+)$/.exec(id)
  if (numbered !== null) return Number(numbered[1])
  let hash = 0
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0
  }
  return (hash % 2_000_000_000) + 1
}

/** Chrome's palette to Aster's: same intent, different names. */
const ASTER_COLOR_OF: Record<string, string> = Object.fromEntries([
  ['grey', 'slate'], // colour-literal:ok grey Chrome's group colour name, translated to an Aster palette id
  ['blue', 'sky'], // colour-literal:ok blue Chrome's group colour name, translated to an Aster palette id
  ['cyan', 'mint'],
  ['green', 'leaf'], // colour-literal:ok green Chrome's group colour name, translated to an Aster palette id
  ['yellow', 'amber'], // colour-literal:ok yellow Chrome's group colour name, translated to an Aster palette id
  ['red', 'rose'], // colour-literal:ok red Chrome's group colour name, translated to an Aster palette id
  ['pink', 'rose'], // colour-literal:ok pink Chrome's group colour name, translated to an Aster palette id
  ['purple', 'iris'], // colour-literal:ok purple Chrome's group colour name, translated to an Aster palette id
  ['orange', 'amber'] // colour-literal:ok orange Chrome's group colour name, translated to an Aster palette id
])

const CHROME_COLOR_OF: Record<string, string> = Object.fromEntries([
  ['sky', 'blue'], // colour-literal:ok blue the reverse translation, back to Chrome's name
  ['mint', 'cyan'],
  ['leaf', 'green'], // colour-literal:ok green the reverse translation, back to Chrome's name
  ['amber', 'yellow'], // colour-literal:ok yellow the reverse translation, back to Chrome's name
  ['rose', 'red'], // colour-literal:ok red the reverse translation, back to Chrome's name
  ['iris', 'purple'], // colour-literal:ok purple the reverse translation, back to Chrome's name
  ['slate', 'grey'] // colour-literal:ok grey the reverse translation, back to Chrome's name
])

const asterColorOf = (color: unknown): string => ASTER_COLOR_OF[String(color)] ?? DEFAULT_GROUP_COLOR

const chromeGroup = (group: TabGroupInfo, windowId: number): Record<string, unknown> => ({
  id: apiGroupId(group.id),
  collapsed: group.collapsed,
  color: CHROME_COLOR_OF[group.color] ?? 'grey', // colour-literal:ok grey Chrome's unknown-colour fallback
  title: group.name,
  windowId
})

/** Chrome's download filters are regular expressions; a literal that is not one is matched literally. */
const matchesFilter = (pattern: string, value: string): boolean => {
  try {
    return new RegExp(pattern).test(value)
  } catch {
    return value.includes(pattern)
  }
}

export class ExtensionShims {
  private readonly host: ShimsHost
  /** The management list as last broadcast, so the next change can say what changed. */
  private managed: ManagedRow[] = []
  /** Chrome download ids are numbers; the store keys rows by string ids. One registry per run. */
  private readonly downloadIds = new Map<string, number>()
  private readonly downloadRows = new Map<number, string>()
  private nextDownloadId = 1
  private downloadSnapshot = new Map<string, DownloadRecord>()
  private groupSnapshot = new Map<number, TabGroupInfo>()
  /** Which extension attached Electron's debugger to a tab, by tab webContents id. */
  private readonly debuggerOwners = new Map<number, string>()
  private readonly offscreen: OffscreenDocuments

  constructor(host: ShimsHost) {
    this.host = host
    this.offscreen = new OffscreenDocuments(host.session)
  }

  /**
   * The preloads and the one IPC handler. Install order matters: this preload must run before
   * electron-chrome-extensions freezes the `chrome` object, or these APIs cannot be added at all.
   */
  install(preloadPath: string): void {
    this.host.session.registerPreloadScript({ id: 'aster-crx-shims-sw', type: 'service-worker', filePath: preloadPath })
    this.host.session.registerPreloadScript({ id: 'aster-crx-shims-frame', type: 'frame', filePath: preloadPath })
    if (!ExtensionShims.handling) {
      ExtensionShims.handling = true
      // Extension pages (frames) answer on the global ipcMain.
      ipcMain.handle(CRX_INVOKE, (event, method: unknown, args: unknown) => {
        const shims = ExtensionShims.bySession.get(event.sender.session)
        if (shims === undefined) throw new Error('Not an extension context')
        return shims.invoke(
          () => shims.callerOf(event),
          typeof method === 'string' ? method : '',
          Array.isArray(args) ? args : []
        )
      })
    }
    // A service worker's `ipcRenderer.invoke` does not reach ipcMain: Electron routes it to that
    // worker's own IpcMainServiceWorker. A handler has to be put on each worker as it starts, which
    // is also the only moment the object exists.
    this.host.session.serviceWorkers.on('running-status-changed', (details) => {
      if (details.runningStatus !== 'starting') return
      const worker = this.host.session.serviceWorkers.getWorkerFromVersionID(details.versionId)
      if (worker === undefined || !worker.scope.startsWith('chrome-extension://')) return
      worker.ipc.removeHandler(CRX_INVOKE)
      worker.ipc.handle(CRX_INVOKE, (_event, method: unknown, args: unknown) =>
        this.invoke(
          () => this.callerOfUrl(worker.scope),
          typeof method === 'string' ? method : '',
          Array.isArray(args) ? args : []
        )
      )
    })
    ExtensionShims.bySession.set(this.host.session, this)
    this.managed = this.host.manager.managedRows()
  }

  private static readonly bySession = new Map<Session, ExtensionShims>()
  private static handling = false

  /** The extension a request came from, or a throw. Every method below starts here. */
  private callerOf(event: IpcMainInvokeEvent): Caller {
    return this.callerOfUrl(event.senderFrame?.url ?? event.sender.getURL())
  }

  private callerOfUrl(url: string): Caller {
    const id = CALLER_PATTERN.exec(url)?.[1]
    if (id === undefined) throw new Error('Not an extension context')
    const extension = this.host.session.extensions.getExtension(id)
    if (extension === undefined || extension === null) throw new Error('Not an installed extension')
    return { extensionId: id, manifest: extension.manifest as LocalManifest }
  }

  private async invoke(
    callerOf: () => Caller,
    method: string,
    args: unknown[]
  ): Promise<unknown> {
    const caller = callerOf()
    const family = method.split('.')[0] ?? ''
    // runtime.getContexts is part of the runtime API, not a permission of its own: it reports the
    // offscreen documents this browser owns, which is exactly what an extension with offscreen needs.
    if (family === 'runtime') return this.runtime(caller, method, args)
    const required = METHOD_PERMISSION[`${family}.`]
    if (required === undefined) throw new Error(`Unknown method ${method}`)
    const declared = caller.manifest.permissions ?? []
    const allowed =
      typeof required === 'string'
        ? declared.includes(required)
        : required.some((permission) => declared.includes(permission))
    if (!allowed) {
      throw new Error(`${caller.extensionId} has no "${String(required)}" permission`)
    }
    switch (family) {
      case 'bookmarks':
        return this.bookmarks(method, args)
      case 'history':
        return this.history(method, args)
      case 'topSites':
        return topSites(this.host.history(), 10)
      case 'sessions':
        return this.sessions(caller, method, args)
      case 'management':
        return this.management(caller, method, args)
      case 'dnr':
        if (this.host.dnr === undefined) throw new Error('declarativeNetRequest is not available in this session')
        return this.host.dnr.call(caller.extensionId, method, args)
      case 'tabs':
        return this.tabs(caller, method, args)
      case 'tabGroups':
        return this.tabGroups(caller, method, args)
      case 'proxy':
        return this.proxy(method, args)
      case 'downloads':
        return this.downloads(caller, method, args)
      case 'identity':
        return this.identity(caller, method, args)
      case 'offscreen':
        return this.offscreenApi(caller, method, args)
      case 'sidePanel':
        throw new Error('chrome.sidePanel is not supported: Aster has no side panel')
      case 'debugger':
        return this.debugger(caller, method, args)
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private bookmarks(method: string, args: unknown[]): unknown {
    const all = this.host.bookmarks()
    switch (method) {
      case 'bookmarks.getTree':
        return [chromeTree(all)]
      case 'bookmarks.get': {
        const ids = Array.isArray(args[0]) ? (args[0] as string[]) : [String(args[0])]
        return ids.map((id) => {
          const node = chromeNode(all, id, id === '0')
          if (node === undefined) throw new Error("Can't find bookmark for id.")
          return node
        })
      }
      case 'bookmarks.getChildren': {
        const children = chromeChildren(all, String(args[0]))
        if (children === undefined) throw new Error("Can't find bookmark for id.")
        return children
      }
      case 'bookmarks.getRecent':
        return recentBookmarks(all, Number(args[0] ?? 0))
      case 'bookmarks.getSubTree': {
        const node = chromeNode(all, String(args[0]), true)
        if (node === undefined) throw new Error("Can't find bookmark for id.")
        return [node]
      }
      case 'bookmarks.search':
        return searchBookmarks(
          all,
          (args[0] ?? '') as string | { query?: string; url?: string; title?: string }
        )
      case 'bookmarks.create': {
        const details = (args[0] ?? {}) as { parentId?: string; title?: string; url?: string }
        const input = createBookmarkInput(details)
        if ('problem' in input) throw new Error(input.problem)
        const saved = this.host.addBookmark(input.url, input.title)
        if (saved === null) throw new Error('The bookmark could not be saved.')
        this.bookmarksChanged(all)
        return chromeNode(this.host.bookmarks(), bookmarkId(saved.url), false)
      }
      case 'bookmarks.update': {
        const id = String(args[0])
        const changes = (args[1] ?? {}) as { title?: string; url?: string }
        const url = urlOfId(id)
        if (url === null || isRootId(id)) throw new Error("Can't find bookmark for id.")
        if (changes.url !== undefined && changes.url !== url) {
          // The id is derived from the url, so a new address is a new node: remove and add, which is
          // what Chrome does for an address change, at the cost of the original addedAt.
          const existing = this.host.bookmarks().find((bookmark) => bookmark.url === url)
          if (existing === undefined) throw new Error("Can't find bookmark for id.")
          this.host.removeBookmark(url)
          this.host.addBookmark(changes.url, changes.title ?? existing.title)
          this.bookmarksChanged(all)
          return chromeNode(this.host.bookmarks(), bookmarkId(changes.url), false)
        }
        if (changes.title !== undefined) {
          const saved = this.host.renameBookmark(url, changes.title)
          if (saved === null) throw new Error("Can't find bookmark for id.")
          this.bookmarksChanged(all)
        }
        return chromeNode(this.host.bookmarks(), id, false)
      }
      case 'bookmarks.remove':
      case 'bookmarks.removeTree': {
        const id = String(args[0])
        const url = urlOfId(id)
        if (url === null || isRootId(id)) throw new Error("Can't find bookmark for id.")
        if (!this.host.removeBookmark(url)) throw new Error("Can't find bookmark for id.")
        this.bookmarksChanged(all)
        return undefined
      }
      case 'bookmarks.move':
        // Honest refusal: the store is one flat, newest-first list. A "move" that did nothing would
        // be reported as success by a sync extension that then trusts its own cache.
        throw new Error('chrome.bookmarks.move is not supported: Aster bookmarks have no folders.')
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private history(method: string, args: unknown[]): unknown {
    const visits = this.host.history()
    switch (method) {
      case 'history.search':
        return searchHistory(
          visits,
          (args[0] ?? {}) as { text?: string; startTime?: number; endTime?: number; maxResults?: number },
          Date.now()
        )
      case 'history.getVisits':
        return visitItems(visits, String((args[0] as { url?: string } | undefined)?.url ?? ''))
      case 'history.addUrl': {
        const url = String((args[0] as { url?: string } | undefined)?.url ?? '')
        if (!/^https?:/i.test(url)) throw new Error('Only http and https pages are recorded.')
        this.host.addVisit(url)
        this.broadcast(
          'history.onVisited',
          [{ id: `h_${Buffer.from(url, 'utf8').toString('base64url')}`, url, title: url, lastVisitTime: Date.now(), visitCount: 1, typedCount: 0 }],
          'history'
        )
        return undefined
      }
      case 'history.deleteUrl': {
        const url = String((args[0] as { url?: string } | undefined)?.url ?? '')
        this.host.removeVisits((visit) => visit.url === url)
        this.broadcast('history.onVisitRemoved', [{ allHistory: false, urls: [url] }], 'history')
        return undefined
      }
      case 'history.deleteRange': {
        const range = (args[0] ?? {}) as { startTime?: number; endTime?: number }
        const from = range.startTime ?? 0
        const to = range.endTime ?? Number.POSITIVE_INFINITY
        this.host.removeVisits((visit) => visit.visitedAt >= from && visit.visitedAt <= to)
        this.broadcast('history.onVisitRemoved', [{ allHistory: false, urls: this.host.history().map((visit) => visit.url) }], 'history')
        return undefined
      }
      case 'history.deleteAll':
        this.host.clearHistory()
        this.broadcast('history.onVisitRemoved', [{ allHistory: true }], 'history')
        return undefined
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }


  // --- tabs and tab groups ------------------------------------------------

  private tabStrip(): NonNullable<ShimsHost['tabs']> {
    const tabs = this.host.tabs
    if (tabs === undefined) throw new Error('Tabs are not available in this session')
    return tabs
  }

  private groupOfId(apiId: number): TabGroupInfo | null {
    return this.tabStrip().groups().find((group) => apiGroupId(group.id) === apiId) ?? null
  }

  private visibleGroup(apiId: number): TabGroupInfo {
    const group = this.groupOfId(apiId)
    if (group === null || !this.tabStrip().visible(group.id)) {
      throw new Error(`No group with id: ${apiId}.`)
    }
    return group
  }

  private tabs(caller: Caller, method: string, args: unknown[]): unknown {
    const tabs = this.tabStrip()
    switch (method) {
      case 'tabs.group': {
        const options = (args[0] ?? {}) as {
          tabIds?: number | number[]
          groupId?: number
          createProperties?: { windowId?: number }
        }
        const ids = uniqueIds(options.tabIds)
        if (ids.length === 0) throw new Error('No tabs to group.')
        for (const id of ids) {
          if (tabs.forWebContents(id) === null) throw new Error(`No tab with id: ${id}.`)
        }
        let group: TabGroupInfo
        if (options.groupId !== undefined) {
          group = this.visibleGroup(options.groupId)
        } else {
          // Chrome lets an unnamed group exist; Aster's tab strip draws a name, so the default is
          // "Group" rather than an empty label the user cannot see or select.
          const created = tabs.createGroup('Group', DEFAULT_GROUP_COLOR)
          if (created === null) throw new Error('The group could not be created.')
          group = created
        }
        tabs.assignGroup(ids, group.id)
        return apiGroupId(group.id)
      }
      case 'tabs.ungroup': {
        const ids = uniqueIds(args[0] as number | number[] | undefined)
        for (const id of ids) {
          if (tabs.forWebContents(id) === null) throw new Error(`No tab with id: ${id}.`)
        }
        if (ids.length > 0) tabs.assignGroup(ids, null)
        return undefined
      }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private tabGroups(caller: Caller, method: string, args: unknown[]): unknown {
    const tabs = this.tabStrip()
    switch (method) {
      case 'tabGroups.get':
        return chromeGroup(this.visibleGroup(Number(args[0])), this.windowId())
      case 'tabGroups.query': {
        const query = (args[0] ?? {}) as Partial<{ title: string; color: string; collapsed: boolean; windowId: number }>
        return tabs
          .groups()
          .filter((group) => tabs.visible(group.id))
          .map((group) => chromeGroup(group, this.windowId()))
          .filter((group) => {
            if (query.windowId !== undefined && group['windowId'] !== query.windowId) return false
            if (query.collapsed !== undefined && group['collapsed'] !== query.collapsed) return false
            if (query.color !== undefined && group['color'] !== query.color) return false
            if (query.title !== undefined) {
              // Chrome treats the title as a regular expression; a literal that is not one matches nothing.
              try {
                if (!new RegExp(query.title).test(String(group['title']))) return false
              } catch {
                return false
              }
            }
            return true
          })
      }
      case 'tabGroups.update': {
        const group = this.visibleGroup(Number(args[0]))
        const changes = (args[1] ?? {}) as { title?: string; color?: string; collapsed?: boolean }
        if (changes.title !== undefined) tabs.renameGroup(group.id, changes.title)
        if (changes.color !== undefined) tabs.setGroupColor(group.id, asterColorOf(changes.color))
        if (changes.collapsed !== undefined) tabs.setGroupCollapsed(group.id, changes.collapsed === true)
        return chromeGroup(this.groupOfId(Number(args[0])) ?? group, this.windowId())
      }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private windowId(): number {
    return this.host.windowId?.() ?? 0
  }

  /**
   * Groups changed - by an extension, or by the user in the tab strip. The difference is what the
   * events say, because Chrome's listeners are told about changes, not about the whole list.
   */
  groupsChanged(groups: readonly TabGroupInfo[], quiet = false): void {
    const after = new Map<number, TabGroupInfo>()
    for (const group of groups) after.set(apiGroupId(group.id), group)
    for (const [id, group] of after) {
      const before = this.groupSnapshot.get(id)
      if (before === undefined) {
        if (!quiet) this.broadcast('tabGroups.onCreated', [chromeGroup(group, this.windowId())], 'tabGroups')
      } else if (
        !quiet &&
        (before.name !== group.name ||
          before.color !== group.color ||
          before.collapsed !== group.collapsed)
      ) {
        this.broadcast('tabGroups.onUpdated', [chromeGroup(group, this.windowId())], 'tabGroups')
      }
    }
    if (!quiet) {
      for (const id of this.groupSnapshot.keys()) {
        if (!after.has(id)) this.broadcast('tabGroups.onRemoved', [id], 'tabGroups')
      }
    }
    this.groupSnapshot = after
  }

  // --- proxy ---------------------------------------------------------------

  private proxy(method: string, args: unknown[]): unknown {
    const proxy = this.host.proxy
    if (proxy === undefined) throw new Error('Proxy settings are not available in this session')
    switch (method) {
      case 'proxy.settings.get':
        return {
          value: proxyConfigOf(proxy.get()),
          levelOfControl: 'controlled_by_this_extension',
          incognitoSpecific: false
        }
      case 'proxy.settings.set': {
        const value = (args[0] as { value?: unknown } | undefined)?.value
        const next = proxySettingsOf(value)
        if (next === null) throw new Error('Invalid proxy configuration.')
        if (proxy.set(next) === null) throw new Error('The proxy configuration was refused.')
        return undefined
      }
      case 'proxy.settings.clear':
        proxy.set(PROXY_DEFAULTS)
        return undefined
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  // --- downloads -----------------------------------------------------------

  private numericDownloadId(rowId: string): number {
    const known = this.downloadIds.get(rowId)
    if (known !== undefined) return known
    const id = this.nextDownloadId++
    this.downloadIds.set(rowId, id)
    this.downloadRows.set(id, rowId)
    return id
  }

  private rowIdOfDownload(id: unknown): string {
    const row = this.downloadRows.get(Number(id))
    if (row === undefined || this.host.downloads?.get(row) === undefined) {
      throw new Error(`Invalid download id ${String(id)}`)
    }
    return row
  }

  private chromeDownload(row: DownloadRecord): Record<string, unknown> {
    const state =
      row.state === 'done' ? 'complete' : row.state === 'running' ? 'in_progress' : 'interrupted'
    return {
      id: this.numericDownloadId(row.id),
      url: row.url,
      filename: row.path || row.filename,
      state,
      paused: false,
      canResume: state === 'interrupted',
      bytesReceived: row.receivedBytes,
      totalBytes: row.totalBytes,
      fileSize: row.state === 'done' ? row.receivedBytes : 0,
      startTime: new Date(row.startedAt).toISOString(),
      exists: row.path !== '',
      incognito: false,
      danger: 'safe',
      byExtensionId: undefined
    }
  }

  private downloads(caller: Caller, method: string, args: unknown[]): unknown {
    const downloads = this.host.downloads
    if (downloads === undefined) throw new Error('Downloads are not available in this session')
    if (method === 'downloads.open' && !(caller.manifest.permissions ?? []).includes('downloads.open')) {
      throw new Error(`${caller.extensionId} has no "downloads.open" permission`)
    }
    switch (method) {
      case 'downloads.download': {
        const options = (args[0] ?? {}) as { url?: string }
        const url = String(options.url ?? '')
        if (!/^https?:/i.test(url)) throw new Error('Invalid URL')
        const id = downloads.start(url)
        if (id === null) throw new Error('The download could not be started.')
        const row = downloads.get(id)
        return row === undefined ? this.numericDownloadId(id) : this.chromeDownload(row).id
      }
      case 'downloads.search': {
        const query = (args[0] ?? {}) as {
          id?: number
          url?: string
          filename?: string
          state?: string
          limit?: number
        }
        const match = (row: DownloadRecord): boolean => {
          if (query.id !== undefined && this.downloadIds.get(row.id) !== query.id) return false
          const item = this.chromeDownload(row)
          if (query.state !== undefined && item['state'] !== query.state) return false
          if (query.url !== undefined && !matchesFilter(query.url, row.url)) return false
          if (query.filename !== undefined && !matchesFilter(query.filename, item['filename'] as string)) {
            return false
          }
          return true
        }
        const rows = downloads.list().filter(match)
        const limited = query.limit !== undefined ? rows.slice(-Math.max(0, query.limit)) : rows
        return limited.map((row) => this.chromeDownload(row))
      }
      case 'downloads.pause':
      case 'downloads.resume':
      case 'downloads.cancel':
        return this.downloadAction(
          method.slice('downloads.'.length),
          this.rowIdOfDownload(args[0]),
          downloads
        )
      case 'downloads.erase': {
        const query = (args[0] ?? {}) as { id?: number }
        const matched = downloads.list().filter(
          (row) => query.id === undefined || this.downloadIds.get(row.id) === query.id
        )
        const erased: number[] = []
        for (const row of matched) {
          if (downloads.remove(row.id)) erased.push(this.numericDownloadId(row.id))
        }
        this.downloadsChanged()
        return erased
      }
      case 'downloads.open':
      case 'downloads.show': {
        const row = downloads.get(this.rowIdOfDownload(args[0]))
        if (row === undefined) throw new Error(`Invalid download id ${String(args[0])}`)
        if (row.path === '') throw new Error('The download has not finished.')
        if (method === 'downloads.show') {
          shell.showItemInFolder(row.path)
          return undefined
        }
        // An extension may open a file it downloaded, which is a Chrome permission of its own; it is
        // still not allowed to launch an arbitrary executable without the user's Downloads folder.
        void shell.openPath(row.path)
        return undefined
      }
      case 'downloads.showDefaultFolder':
        void shell.openPath(app.getPath('downloads'))
        return undefined
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private downloadAction(
    action: string,
    rowId: string,
    downloads: NonNullable<ShimsHost['downloads']>
  ): unknown {
    const ok =
      action === 'pause'
        ? downloads.pause(rowId)
        : action === 'resume'
          ? downloads.resume(rowId)
          : downloads.cancel(rowId)
    if (!ok) throw new Error(`The download cannot be ${action}d.`)
    return undefined
  }

  /** Download rows changed: `onCreated` for new ones, `onChanged` for progress or state. */
  downloadsChanged(quiet = false): void {
    const rows = this.host.downloads?.list() ?? []
    const after = new Map(rows.map((row) => [row.id, row]))
    for (const [id, row] of after) {
      const before = this.downloadSnapshot.get(id)
      const numeric = this.numericDownloadId(id)
      if (before === undefined) {
        if (!quiet) this.broadcast('downloads.onCreated', [this.chromeDownload(row)], 'downloads')
        continue
      }
      if (quiet) continue
      const delta: Record<string, unknown> = {}
      if (before.state !== row.state) {
        delta['state'] = this.chromeDownload(row)['state']
      }
      if (before.receivedBytes !== row.receivedBytes) delta['bytesReceived'] = row.receivedBytes
      if (before.path !== row.path) delta['filename'] = row.path === '' ? row.filename : row.path
      if (Object.keys(delta).length > 0) {
        this.broadcast('downloads.onChanged', [numeric, delta], 'downloads')
      }
    }
    if (!quiet) {
      for (const id of this.downloadSnapshot.keys()) {
        if (!after.has(id)) {
          this.broadcast('downloads.onErased', [this.downloadIds.get(id) ?? -1], 'downloads')
        }
      }
    }
    this.downloadSnapshot = after
  }

  // --- identity, offscreen, debugger --------------------------------------

  private async identity(caller: Caller, method: string, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'identity.launchWebAuthFlow':
        return launchWebAuthFlow(
          this.host.session,
          caller.extensionId,
          (args[0] ?? {}) as { url?: string; interactive?: boolean }
        )
      case 'identity.getAuthToken':
        // Chrome's token comes from its own Google OAuth client; this browser has none, and pretending
        // to mint one would hand the extension a value no Google service accepts.
        throw new Error('getAuthToken needs Chrome’s own sign-in; use launchWebAuthFlow instead')
      case 'identity.getProfileUserInfo':
        return { id: '', email: '' }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private offscreenApi(caller: Caller, method: string, args: unknown[]): unknown {
    switch (method) {
      case 'offscreen.createDocument': {
        const options = (args[0] ?? {}) as { url?: string }
        this.offscreen.create(caller.extensionId, String(options.url ?? ''))
        return undefined
      }
      case 'offscreen.closeDocument':
        this.offscreen.close(caller.extensionId)
        return undefined
      case 'offscreen.hasDocument':
        return this.offscreen.has(caller.extensionId)
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private runtime(caller: Caller, method: string, args: unknown[]): unknown {
    switch (method) {
      case 'runtime.getContexts':
        return this.offscreen.contexts(caller.extensionId)
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private debuggerContents(tabId: unknown): WebContents {
    const id = Number(tabId)
    const tab = this.tabStrip().forWebContents(id)
    if (tab === null) throw new Error(`No tab with id: ${id}.`)
    const contents = allWebContents.fromId(id)
    if (contents == null || contents.isDestroyed()) throw new Error(`No tab with id: ${id}.`)
    return contents
  }

  private async debugger(caller: Caller, method: string, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'debugger.getTargets': {
        const targets: Array<Record<string, unknown>> = []
        for (const contents of allWebContents.getAllWebContents()) {
          if (contents.isDestroyed() || contents.session !== this.host.session) continue
          if (this.host.tabs?.forWebContents(contents.id) == null) continue
          targets.push({
            id: contents.id,
            tabId: contents.id,
            type: 'page',
            title: contents.getTitle(),
            url: contents.getURL(),
            attached: contents.debugger.isAttached()
          })
        }
        return targets
      }
      case 'debugger.attach': {
        const target = (args[0] ?? {}) as { tabId?: number }
        const contents = this.debuggerContents(target.tabId)
        if (contents.debugger.isAttached()) {
          throw new Error(`Another debugger is already attached to the tab with id: ${contents.id}.`)
        }
        const version = typeof args[1] === 'string' ? args[1] : '1.3'
        contents.debugger.attach(version)
        this.debuggerOwners.set(contents.id, caller.extensionId)
        contents.debugger.on('message', (_event, methodName, params) => {
          this.sendToExtension(caller.extensionId, {
            name: 'debugger.onEvent',
            args: [{ tabId: contents.id, method: methodName, params }]
          })
        })
        contents.debugger.once('detach', (_event, reason) => {
          this.debuggerOwners.delete(contents.id)
          this.sendToExtension(caller.extensionId, {
            name: 'debugger.onDetach',
            args: [{ tabId: contents.id, reason }]
          })
        })
        return undefined
      }
      case 'debugger.detach': {
        const target = (args[0] ?? {}) as { tabId?: number }
        const contents = this.debuggerContents(target.tabId)
        const owner = this.debuggerOwners.get(contents.id)
        if (owner !== caller.extensionId) {
          throw new Error(`Debugger is not attached to the tab with id: ${contents.id}.`)
        }
        contents.debugger.detach()
        return undefined
      }
      case 'debugger.sendCommand': {
        const target = (args[0] ?? {}) as { tabId?: number }
        const contents = this.debuggerContents(target.tabId)
        if (this.debuggerOwners.get(contents.id) !== caller.extensionId) {
          throw new Error(`Debugger is not attached to the tab with id: ${contents.id}.`)
        }
        return contents.debugger.sendCommand(String(args[1]), (args[2] ?? {}) as Record<string, unknown>)
      }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  /** Whether the caller may see closed tabs' addresses (Chrome: the tabs permission or host access). */
  private seesUrls(caller: Caller): boolean {
    const permissions = caller.manifest.permissions ?? []
    if (permissions.includes('tabs')) return true
    return (caller.manifest.host_permissions ?? []).length > 0 || permissions.some((p) => p.includes('://'))
  }

  private sessions(caller: Caller, method: string, args: unknown[]): unknown {
    switch (method) {
      case 'sessions.getRecentlyClosed':
        return recentlyClosed(this.host.closedTabs(), {
          maxResults: Number(args[0] ?? 25),
          showsUrl: () => this.seesUrls(caller)
        })
      case 'sessions.restore': {
        const sessionId = args[0] === undefined ? undefined : String(args[0])
        const closed = [...this.host.closedTabs()].sort((a, b) => b.closedAt - a.closedAt)
        const target = sessionId === undefined ? (closed[0] ?? null) : closedTabOf(sessionId)
        if (target === null) return undefined
        this.host.restoreClosed(target.url)
        this.closedChanged()
        return {
          lastModified: Math.floor(target.closedAt / 1000),
          tab: { sessionId: sessionId ?? '', url: target.url, title: target.title }
        }
      }
      case 'sessions.getDevices':
        return []
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  private async management(caller: Caller, method: string, args: unknown[]): Promise<unknown> {
    const rows = this.host.manager.managedRows()
    switch (method) {
      case 'management.getAll':
        return rows.map(extensionInfo)
      case 'management.get': {
        const row = rows.find((candidate) => candidate.id === String(args[0]))
        if (row === undefined) throw new Error(`Failed to find extension with id ${String(args[0])}`)
        return extensionInfo(row)
      }
      case 'management.getSelf': {
        const row = rows.find((candidate) => candidate.id === caller.extensionId)
        if (row === undefined) throw new Error('Not an installed extension')
        return extensionInfo(row)
      }
      case 'management.setEnabled': {
        // Awaited before answering: a listener that asks what happened next must not see the old
        // state because the answer left before the load did.
        await this.host.manager.setEnabled(String(args[0]), Boolean(args[1]))
        this.extensionsChanged()
        return undefined
      }
      case 'management.uninstall':
        await this.host.manager.uninstall(String(args[0]))
        this.extensionsChanged()
        return undefined
      case 'management.getPermissionWarningsById':
        return []
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  /** A new extension state to tell `management` listeners about. */
  extensionsChanged(): void {
    const after = this.host.manager.managedRows()
    for (const event of managementEvents(this.managed, after)) {
      this.broadcast(event.name, event.args, 'management')
    }
    this.managed = after
  }

  /** Bookmarks changed (the user, the bookmarks page, an extension): the difference, as events. */
  bookmarksChanged(before: readonly Bookmark[]): void {
    for (const event of bookmarkEvents(before, this.host.bookmarks())) {
      this.broadcast(event.name, event.args, 'bookmarks')
    }
  }

  /** A page was visited: `history.onVisited`. */
  visited(visit: Visit): void {
    this.broadcast(
      'history.onVisited',
      [
        {
          id: `h_${Buffer.from(visit.url, 'utf8').toString('base64url')}`,
          url: visit.url,
          title: visit.title,
          lastVisitTime: visit.visitedAt,
          visitCount: 1,
          typedCount: 0
        }
      ],
      'history'
    )
  }

  closedChanged(): void {
    this.broadcast('sessions.onChanged', [], 'sessions')
  }

  /**
   * One event, to every extension that declared `permission`: its open pages and its service worker
   * (started first when it has stopped). Chrome's rule is that only extensions holding the API's
   * permission can add the listener at all, so the permission is the filter.
   */
  broadcast(name: string, args: unknown[], permission: string): void {
    const event: CrxEvent = { name, args }
    for (const extension of this.host.session.extensions.getAllExtensions()) {
      if (!(extension.manifest.permissions ?? []).includes(permission)) continue
      this.sendToExtension(extension.id, event)
    }
  }

  private sendToExtension(extensionId: string, event: CrxEvent): void {
    // Delivered best effort, and never allowed to throw into the caller: a bookmark that could not be
    // saved because a listener was unreachable would be the mutation reporting a failure it did not
    // have. Each target is tried on its own; one bad context does not stop the rest.
    for (const contents of allWebContents.getAllWebContents()) {
      if (contents.isDestroyed() || contents.session !== this.host.session) continue
      if (!belongsTo(contents.getURL(), extensionId)) continue
      try {
        contents.send(CRX_EVENT, event)
      } catch (error) {
        console.warn(`[extensions] ${extensionId}: a page did not take an event`, error)
      }
    }
    const scope = `chrome-extension://${extensionId}/`
    // `getAllRunning()` is keyed by version id; the value does not always carry it (Electron 45's
    // ServiceWorkerInfo is `{renderProcessId, scope, scriptUrl}` at runtime).
    const running = Object.entries(this.host.session.serviceWorkers.getAllRunning()).find(([, info]) =>
      info.scope.startsWith(scope)
    )
    const worker =
      running === undefined
        ? undefined
        : this.host.session.serviceWorkers.getWorkerFromVersionID(Number(running[0]))
    if (worker !== undefined) {
      try {
        worker.send(CRX_EVENT, event)
        return
      } catch (error) {
        console.warn(`[extensions] ${extensionId}: its worker did not take an event`, error)
      }
    }
    void this.host.session.serviceWorkers
      .startWorkerForScope(scope)
      .then((started) => started.send(CRX_EVENT, event))
      .catch(() => undefined)
  }
}
