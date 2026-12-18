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
  webContents as allWebContents,
  type IpcMainInvokeEvent,
  type Session
} from 'electron'

import { CRX_EVENT, CRX_INVOKE, METHOD_PERMISSION, type CrxEvent } from '../../shared/extensions'
import type { AuthAnswer, AuthChallenge } from '../auth-broker'
import { canAnswerAuth, chromeAuthDetails, mayProvideAuth, type AuthResponse } from './auth-provider'
import type { Bookmark } from '../bookmark-store'
import type { Visit } from '../history-store'

import { bookmarkEvents } from './bookmarks'
import { topSites } from './history'
import type { LocalManifest } from './manifest'
import { handleIpc } from '../ipc-handle'
import { ChromePermissions } from './crx-permissions'
import { EventAckTracker } from './event-ack'
import { ManagementShim } from './shims-management'
import type { Caller, ShimsHost } from './shims-host'

export type { ShimsHost } from './shims-host'

const CALLER_PATTERN = /^chrome-extension:\/\/([a-p]{32})\//

const belongsTo = (url: string, extensionId: string): boolean =>
  url.startsWith(`chrome-extension://${extensionId}/`)

export class ExtensionShims extends ManagementShim {
  private readonly permissions: ChromePermissions
  private readonly eventAcks = new EventAckTracker()

  constructor(host: ShimsHost) {
    super(host)
    this.permissions = new ChromePermissions({
      session: host.session,
      store: host.manager,
      ask: host.askPermission ?? (() => Promise.resolve(false)),
      notify: (extensionId, event) => this.sendToExtension(extensionId, event),
      extensionsFolder: host.extensionsFolder ?? ''
    })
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
      // Extension pages (frames) answer on the global ipcMain; the gate admits only extension frames.
      handleIpc(CRX_INVOKE, ['extension'], (event, method: unknown, args: unknown) => {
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

  /** Ask the shims that own this session (default or a browsing profile). */
  static askAuthForSession(session: Session | null | undefined, challenge: AuthChallenge): Promise<AuthAnswer> {
    if (session === null || session === undefined) return Promise.resolve(undefined)
    const shims = ExtensionShims.bySession.get(session)
    return shims === undefined ? Promise.resolve(undefined) : shims.askAuth(challenge)
  }
  private readonly pendingAuth = new Map<string, { resolve: (answer: AuthAnswer) => void; timer: ReturnType<typeof setTimeout> }>()
  private authSeq = 0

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
    if (family === 'events') return this.events(caller, method, args)
    if (family === 'permissions') return this.permissionsApi(caller, method, args)
    const required = METHOD_PERMISSION[`${family}.`]
    if (required === undefined) throw new Error(`Unknown method ${method}`)
    const held = this.permissions.held(caller).permissions
    const allowed =
      typeof required === 'string'
        ? held.includes(required)
        : required.some((permission) => held.includes(permission))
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
      case 'webRequest':
        return this.webRequest(caller, method, args)
      case 'proxy':
        return this.proxy(caller, method, args)
      case 'downloads':
        return this.downloads(caller, method, args)
      case 'identity':
        return this.identity(caller, method, args)
      case 'offscreen':
        return this.offscreenApi(caller, method, args)
      case 'sidePanel':
        if (this.host.sidePanel === undefined) throw new Error('chrome.sidePanel is not available in this session')
        return this.host.sidePanel.call(caller.extensionId, method, args)
      case 'debugger':
        return this.debugger(caller, method, args)
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  /** chrome.permissions for this session's extensions. */
  private permissionsApi(caller: Caller, method: string, args: unknown[]): unknown {
    switch (method) {
      case 'permissions.getAll':
        return this.permissions.getAll(caller)
      case 'permissions.contains':
        return this.permissions.contains(caller, args[0])
      case 'permissions.request':
        return this.permissions.request(caller, args[0], args[1] === true)
      case 'permissions.remove':
        return this.permissions.remove(caller, args[0])
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  /** Worker event acknowledgements; only a worker receives an ack token. */
  private events(caller: Caller, method: string, args: unknown[]): unknown {
    if (method !== 'events.ack') throw new Error(`Unknown method ${method}`)
    const ack = String(args[0] ?? '')
    this.eventAcks.ack(caller.extensionId, ack)
    return undefined
  }

  /** Whether the caller may see closed tabs' addresses (Chrome: tabs permission or host access). */
  protected override seesUrls(caller: Caller): boolean {
    const held = this.permissions.held(caller)
    return held.permissions.includes('tabs') || held.origins.length > 0
  }

  /**
   * Deliver a proxy/site auth challenge to eligible extensions and wait for the first answer.
   * Electron never asks an extension's onAuthRequired directly; this is the bridge that does.
   */
  async askAuth(challenge: AuthChallenge): Promise<AuthAnswer> {
    const eligible = this.host.session.extensions
      .getAllExtensions()
      .filter((extension) => canAnswerAuth(extension.manifest as LocalManifest, challenge.url))
    if (eligible.length === 0) return undefined
    const requestId = `wr-${++this.authSeq}`
    const details = chromeAuthDetails(requestId, challenge, -1)
    return new Promise<AuthAnswer>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingAuth.delete(requestId)
        resolve(undefined)
      }, 500)
      this.pendingAuth.set(requestId, { resolve, timer })
      for (const extension of eligible) {
        this.sendToExtension(extension.id, { name: 'webRequest.onAuthRequired', args: [details] })
      }
    })
  }

  private webRequest(caller: Caller, method: string, args: unknown[]): unknown {
    if (method !== 'webRequest.authResponse') throw new Error(`Unknown method ${method}`)
    if (!mayProvideAuth(caller.manifest)) {
      throw new Error(`${caller.extensionId} has no webRequest auth provider permission`)
    }
    const requestId = typeof args[0] === 'string' ? args[0] : ''
    const response = args[1] as AuthResponse | undefined
    const pending = this.pendingAuth.get(requestId)
    if (pending === undefined) return false
    clearTimeout(pending.timer)
    this.pendingAuth.delete(requestId)
    if (response?.cancel === true) pending.resolve('cancel')
    else if (typeof response?.authCredentials?.username === 'string' && typeof response.authCredentials.password === 'string') {
      pending.resolve({ username: response.authCredentials.username, password: response.authCredentials.password })
    } else pending.resolve(undefined)
    return true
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
      const caller: Caller = { extensionId: extension.id, manifest: extension.manifest as LocalManifest }
      if (!this.permissions.held(caller).permissions.includes(permission)) continue
      this.sendToExtension(extension.id, event)
    }
  }

  /** Deliver to a worker while keeping it alive until its listeners acknowledge or the hold expires. */
  private deliverToWorker(extensionId: string, worker: { startTask?: () => { end(): void }; send: (channel: string, value: unknown) => void }, event: CrxEvent): void {
    this.eventAcks.start(extensionId, worker, (value) => worker.send(CRX_EVENT, value), event)
  }

  protected sendToExtension(extensionId: string, event: CrxEvent): void {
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
      this.deliverToWorker(extensionId, worker, event)
      return
    }
    void this.host.session.serviceWorkers
      .startWorkerForScope(scope)
      .then((started) => this.deliverToWorker(extensionId, started, event))
      .catch(() => undefined)
  }
}
