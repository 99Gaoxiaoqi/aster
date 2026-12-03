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
import { ipcMain, webContents as allWebContents, type IpcMainInvokeEvent, type Session } from 'electron'

import { CRX_EVENT, CRX_INVOKE, METHOD_PERMISSION, type CrxEvent } from '../../shared/extensions'
import type { Bookmark } from '../bookmark-store'
import type { Visit } from '../history-store'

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
}

interface Caller {
  extensionId: string
  manifest: LocalManifest
}

const CALLER_PATTERN = /^chrome-extension:\/\/([a-p]{32})\//

const belongsTo = (url: string, extensionId: string): boolean =>
  url.startsWith(`chrome-extension://${extensionId}/`)

export class ExtensionShims {
  private readonly host: ShimsHost
  /** The management list as last broadcast, so the next change can say what changed. */
  private managed: ManagedRow[] = []

  constructor(host: ShimsHost) {
    this.host = host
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
