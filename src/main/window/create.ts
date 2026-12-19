/**
 * One window, from its first frame to its close handlers.
 *
 * The composition root still owns the lifecycles this function touches: the window registry, the
 * window-state map, the private-session map, the current main window and the activity migration.
 * They arrive as dependencies, so this file can describe "how a window is created" without becoming
 * a second owner of state that other parts of the process also update.
 *
 * Positional contract: for a private window, `sitePermissions.installPrivate` runs after the
 * in-memory session exists and before either `loadURL` or `loadFile`. The page must never get a
 * chance to ask for a permission before the handler that answers it is installed.
 */

import type { BrowserWindow, Rectangle, Session } from 'electron'

import type { ActivityInput } from '../activity-log'
import type { AgentNotifications } from '../agent-notifications'
import type { BrowserManager } from '../browser-manager'
import type { ExtensionShims } from '../extensions/shims'
import type { MediaManager } from '../media-manager'
import type { NetworkLog } from '../network-log'
import type { PermissionStore } from '../permission-store'
import type { Persistence } from '../persistence/init'
import type { QuitHold } from '../quit-hold'
import type { SettingsStore } from '../settings-store'
import type { SignIns } from '../sign-ins'
import type { SitePermissions } from '../site-permissions/init'
import type { SpacesStore } from '../spaces-store'
import type { WindowRegistry } from '../window-registry'
import type { WindowState } from '../window-state'
import type { SessionSnapshot } from '../../shared/tab-session'
import type { WindowKind } from '../../shared/window-model'
import type { AppAction, ActionId } from '../../shared/actions'
import type { PermissionCard } from '../../shared/types'
import type { inMemorySessionFor } from '../browser-manager'
import type { privatePartitionFor, littleWindowBounds } from '../../shared/window-model'
import type { registerShortcuts, ShortcutBinding } from '../shortcuts'
import type { hostOf } from '../adblock-net'
import type { IpcSurface } from '../ipc-sender'

/**
 * Where a shell window is allowed to navigate.
 *
 * Every shell kind (regular, private, little) runs with the privileged preload, so a navigation that
 * replaced its document with any other page would hand `window.aster` to that page. The only document
 * allowed is the one this window was created to show: its production renderer file, or in dev the
 * dev server's own origin. Plain web links leave the shell through `handleWindowOpen` (the same route
 * a popup takes); everything else is refused.
 *
 * Pure on purpose: `create.ts` has no runtime imports of app state, so the URL comparison lives here
 * (only the global `URL` is used) and the window factory calls it from the event listeners.
 */
export type ShellNavigationDecision = 'allow' | 'external' | 'deny'

export interface ShellNavigationLock {
  readonly kind: WindowKind
  readonly renderer: string
  readonly littleRenderer: string
  readonly devUrl?: string | undefined
}

const decodeUrlPath = (pathname: string): string => {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

const isOwnRendererFile = (target: URL, ownFile: string): boolean => {
  if (target.protocol !== 'file:' || target.host !== '') return false
  const actual = `/${target.pathname.replace(/^\/+/, '')}`
  const expected = `/${ownFile.replace(/\\/g, '/').replace(/^\/+/, '')}`
  const fold = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)
  return fold(decodeUrlPath(actual)) === fold(expected)
}

export function decideShellNavigation(lock: ShellNavigationLock, url: string): ShellNavigationDecision {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    return 'deny'
  }
  if (lock.devUrl !== undefined) {
    try {
      const dev = new URL(lock.devUrl)
      if ((target.protocol === 'http:' || target.protocol === 'https:') && target.origin === dev.origin) {
        return 'allow'
      }
    } catch {
      // An unusable dev URL allows no document; the request is judged below like any other.
    }
  } else {
    const ownFile = lock.kind === 'little' ? lock.littleRenderer : lock.renderer
    if (isOwnRendererFile(target, ownFile)) return 'allow'
  }
  if (target.protocol === 'http:' || target.protocol === 'https:') return 'external'
  return 'deny'
}

/**
 * One window and the things that must die with it.
 *
 * `browser` is the window's tab model. It is stored beside the window rather than in a second map so
 * the registry's kind and the manager can never disagree about which window they describe.
 */
export interface WindowContext {
  readonly kind: WindowKind
  readonly win: BrowserWindow
  browser: BrowserManager
  /** A private window's own in-memory session; null for every other kind. */
  readonly privateSession: Session | null
  /** The window's keyboard binding; disposed with the window. */
  shortcuts: ShortcutBinding | null
  /** Remembered for the frame's first restore; `openInitial` consumes it once. */
  snapshot: SessionSnapshot | null
  /** Set before a deliberate destroy, so the close handler runs once. */
  closing: boolean
}

/** The page visit the browser manager reports after a navigation. */
interface PageVisit {
  title: string
  url: string
  owner: 'user' | 'agent'
  profileId: string
}

export interface WindowCreateDeps {
  /** The platform constructor, injected so the create path is testable without Electron. */
  BrowserWindow: new (options: Electron.BrowserWindowConstructorOptions) => BrowserWindow
  BrowserManager: typeof BrowserManager
  QuitHold: typeof QuitHold
  inMemorySessionFor: typeof inMemorySessionFor
  privatePartitionFor: typeof privatePartitionFor
  littleWindowBounds: typeof littleWindowBounds
  registerShortcuts: typeof registerShortcuts
  hostOf: typeof hostOf
  applyBrowserIdentity: (session: Session) => void
  defaultWindowState: WindowState
  defaultProfileId: string
  actions: readonly AppAction[]
  newId: () => string
  pointerWorkArea: () => Rectangle
  rendererUrl: () => string | undefined
  paths: {
    preload: string
    renderer: string
    littleRenderer: string
  }

  /** Root-owned registries and stores that outlive one window. */
  registerIpcSurface: (webContentsId: number, surface: IpcSurface) => () => void
  windows: WindowRegistry<WindowContext>
  windowStateByWindow: Map<number, WindowState>
  privateWindowSessions: Map<number, Session>
  persistence: Persistence
  agentNotifications: AgentNotifications
  networkLog: NetworkLog
  sitePermissions: SitePermissions
  storesFor: (profileId: string) => { history: { append: (visit: PageVisit) => void } }
  settings: () => SettingsStore | null
  signIns: () => SignIns | null
  extensionShims: () => ExtensionShims | null
  permissions: () => PermissionStore | null
  activity: () => { append: (entry: ActivityInput) => void } | null
  spaces: () => SpacesStore | null
  mediaManager: () => MediaManager | null
  agentTabLimit: () => number
  keyOverrides: () => Readonly<Record<string, string | null>>

  /** Actions whose lifetime stays in the composition root. */
  installInternalProtocols: (session: Session) => void
  sendTo: (context: WindowContext, event: unknown) => void
  handleWindowOpen: (context: WindowContext, url: string, disposition: string) => void
  startActivityMigrationOnce: () => void
  onMainWindowClosed: (win: BrowserWindow) => void
  quitApp: () => void
}

/**
 * When a crashed shell renderer comes back: after a pause that doubles with each crash in the last
 * minute, and not by itself past the limit. A renderer that crashes as it loads would otherwise reload
 * forever; Chrome's sad tab and VS Code's extension host stop the same way and leave the next try to
 * the person.
 */
export class CrashLoop {
  private crashes: number[] = []
  private readonly max: number
  private readonly windowMs: number
  private readonly firstMs: number

  constructor(max = 3, windowMs = 60_000, firstMs = 300) {
    this.max = max
    this.windowMs = windowMs
    this.firstMs = firstMs
  }

  /** A crash now: the pause before bringing it back (ms), or null when it has crashed too often. */
  next(now = Date.now()): number | null {
    this.crashes = this.crashes.filter((at) => now - at < this.windowMs)
    this.crashes.push(now)
    if (this.crashes.length > this.max) return null
    return this.firstMs * 2 ** (this.crashes.length - 1)
  }

  /** A successful load or a manual reload starts the count again. */
  reset(): void {
    this.crashes = []
  }
}

export interface CreateWindowOptions {
  kind: WindowKind
  state?: WindowState
  snapshot?: SessionSnapshot | null
  requested?: { width?: number; height?: number }
}

export function createWindow(deps: WindowCreateDeps, options: CreateWindowOptions): WindowContext {
  const kind = options.kind
  const savedState = options.state ?? { ...deps.defaultWindowState }
  // A Little Window is centred on the display under the pointer; a regular or private window returns
  // where it last was, and the OS places a new one when there is no remembered position.
  const little =
    kind === 'little'
      ? deps.littleWindowBounds(deps.pointerWorkArea(), options.requested)
      : null
  const frameBounds = little ?? {
    width: savedState.width,
    height: savedState.height,
    ...(savedState.x === undefined || savedState.y === undefined ? {} : { x: savedState.x, y: savedState.y })
  }
  // A private window's shell and its pages share one in-memory session: a different session for the
  // chrome would write its storage to disk while the page it shows claimed to be private.
  const privateSession =
    kind === 'private' ? deps.inMemorySessionFor(deps.privatePartitionFor(deps.newId())) : null
  if (privateSession !== null) deps.installInternalProtocols(privateSession)

  const win = new deps.BrowserWindow({
    ...frameBounds,
    minWidth: kind === 'little' ? 320 : 1060,
    minHeight: kind === 'little' ? 240 : 640,
    show: false,
    frame: false,
    backgroundColor: '#f5f5f5', // colour-literal:ok #f5f5f5 --backboard: the window paints before any stylesheet; the light board is neutral near-white
    title: 'Aster',
    webPreferences: {
      preload: deps.paths.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      ...(privateSession === null ? {} : { session: privateSession })
    }
  })

  let context: WindowContext
  /** The card this window is showing, so its notification goes when the card does. */
  let shownCard: PermissionCard | null = null
  let manager!: BrowserManager

  manager = new deps.BrowserManager(
    win,
    (event) => {
      deps.sendTo(context, event)
      // Extensions see regular windows only. A private or Little window never reaches this branch.
      if (event.type === 'tabs' && kind === 'regular') deps.extensionShims()?.groupsChanged(event.groups ?? [])
    },
    deps.agentTabLimit(),
    // A private or Little window writes no history and no activity: the sink is absent, not called and
    // filtered later, so there is no path on which one could be recorded.
    kind === 'regular'
      ? (visit) => {
          const stores = deps.storesFor(visit.profileId)
          stores.history.append(visit)
          // A visit is what keeps a sliding sign-in alive, and a login just now is what puts a site
          // on the list. Agent tabs are excluded: the agent's own navigation is not the person's use.
          if (visit.owner === 'user') deps.signIns()?.visited(visit.url, visit.title)
          if (visit.profileId === deps.defaultProfileId) {
            deps.extensionShims()?.visited({
              id: '',
              title: visit.title,
              url: visit.url,
              visitedAt: Date.now(),
              ...(visit.owner === undefined ? {} : { owner: visit.owner })
            })
          }
        }
      : undefined,
    deps.permissions() ?? undefined,
    (card) => {
      const previous = shownCard
      shownCard = card
      // The question that just left the screen is answered as far as the page is concerned, and the
      // one arriving asks. Both are the state machine's own events, not a state written around it.
      if (previous !== null) {
        if (previous.tabId !== undefined) manager.applyPresence(previous.tabId, 'input:answer')
        deps.agentNotifications.discard(previous.tabId ?? 0)
      }
      deps.sendTo(context, { type: 'permission', card })
      if (card !== null) {
        const tabId = card.tabId ?? manager.activeTab()?.id
        if (tabId !== undefined) {
          if (card.tabId !== undefined) manager.applyPresence(card.tabId, 'input:request')
          const tab = manager.getTab(tabId)
          const site = card.site ?? deps.hostOf(card.url ?? '') ?? tab?.title ?? ''
          deps.agentNotifications.needsYou({
            tabId,
            window: win,
            site,
            body: card.summary,
            on: true,
            show: () => {
              if (win.isDestroyed()) return
              if (win.isMinimized()) win.restore()
              manager.activate(tabId)
              win.show()
              win.focus()
              // The card is still waiting in main; putting it back on screen is all a click may do.
              deps.sendTo(context, { type: 'permission', card })
            }
          })
        }
      }
    },
    kind === 'regular' ? (entry) => deps.activity()?.append(entry) : undefined,
    // Read at call time, not copied: a pin added in the settings page has to protect its tab immediately,
    // and a snapshot taken at startup would keep protecting the tabs that used to be pinned.
    () => deps.spaces()?.state().pins.map((pin) => pin.url) ?? []
  )
  context = {
    kind,
    win,
    browser: manager,
    privateSession,
    shortcuts: null,
    snapshot: options.snapshot ?? null,
    closing: false
  }
  manager.setMediaWatch(
    (tabId, webContents, title) => deps.mediaManager()?.watchTab(tabId, webContents, title),
    (tabId, title) => deps.mediaManager()?.setTabTitle(tabId, title)
  )
  manager.setNetworkLog(deps.networkLog)
  const shellCrashLoop = new CrashLoop()
  win.webContents.on('did-finish-load', () => shellCrashLoop.reset())
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return
    const delay = shellCrashLoop.next()
    if (delay === null) {
      console.error('[crash] shell renderer crashed too often; automatic reload stopped')
      return
    }
    console.error('[crash] shell renderer gone:', details.reason)
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload()
    }, delay)
  })
  deps.windows.add(win.id, kind, context)
  if (kind === 'regular') deps.windowStateByWindow.set(win.id, savedState)
  if (privateSession !== null) {
    deps.privateWindowSessions.set(win.id, privateSession)
    deps.applyBrowserIdentity(privateSession)
    deps.sitePermissions.installPrivate(privateSession)
  }

  // Kept at the last normal bounds, so maximizing and restoring within the session does not shrink the
  // window each time; `getNormalBounds` is the source while maximized, and this is its last answer.
  let normalBounds: { width: number; height: number; x?: number; y?: number } = {
    width: savedState.width,
    height: savedState.height,
    ...(savedState.x === undefined || savedState.y === undefined ? {} : { x: savedState.x, y: savedState.y })
  }
  let stateReady = false
  let stateTimer: NodeJS.Timeout | undefined
  const rememberNow = (): void => {
    clearTimeout(stateTimer)
    stateTimer = undefined
    if (kind !== 'regular' || !stateReady || win.isDestroyed()) return
    const fullscreen = win.isFullScreen()
    const maximized = !fullscreen && win.isMaximized()
    if (!fullscreen && !maximized) normalBounds = win.getBounds()
    deps.windowStateByWindow.set(win.id, { ...normalBounds, maximized, fullscreen })
    deps.persistence.writeWindowStateList()
  }
  const rememberSoon = (): void => {
    clearTimeout(stateTimer)
    stateTimer = setTimeout(rememberNow, 400)
  }

  win.once('ready-to-show', () => {
    win.show()
    // Full screen first: `maximize` on a full-screen window is a no-op at best, and the two flags are
    // separate facts - a window left full screen must not come back merely maximized.
    if (kind === 'regular' && savedState.fullscreen) win.setFullScreen(true)
    else if (kind === 'regular' && savedState.maximized) win.maximize()
    stateReady = true
    // After the first frame, not before: creating the database measures 138 ms, and on the startup path that is a
    // slower launch rather than a background job. The store's constructor opens nothing, so this is the first
    // moment any activity file is touched.
    deps.startActivityMigrationOnce()
  })
  win.on('focus', () => deps.windows.touch(win.id))
  if (kind === 'regular') {
    win.on('resize', rememberSoon)
    win.on('move', rememberSoon)
    win.on('maximize', () => {
      rememberSoon()
      deps.sendTo(context, { type: 'window', maximized: true })
    })
    win.on('unmaximize', () => {
      rememberSoon()
      deps.sendTo(context, { type: 'window', maximized: false })
    })
    win.on('enter-full-screen', rememberSoon)
    win.on('leave-full-screen', rememberSoon)
  }
  win.on('closed', () => {
    deps.windows.remove(win.id)
    deps.windowStateByWindow.delete(win.id)
    context.shortcuts?.dispose()
    if (privateSession !== null) {
      deps.privateWindowSessions.delete(win.id)
      // Electron has no "destroy this session": clearing is the observable part of the promise, and
      // the partition having no `persist:` prefix is what guarantees nothing was written.
      void privateSession.clearStorageData().catch(() => undefined)
      void privateSession.clearCache().catch(() => undefined)
    }
    deps.onMainWindowClosed(win)
  })
  win.on('close', (event) => {
    if (context.closing) return
    event.preventDefault()
    context.closing = true
    rememberNow()
    context.browser.close()
    win.destroy()
  })

  // Claim the keys here, before any page can swallow them: a renderer-side listener runs after the
  // page has seen the event, so Ctrl+W would close the tab and the page would act on it too.
  // Disposed with the window - a listener left holding a destroyed webContents throws on the next
  // keystroke, and the crash happens somewhere unrelated to the cause.
  // A Little Window has one button and no browser keys; giving it the table would send every shortcut
  // into a renderer that has no tabs to act on.
  if (kind !== 'little') {
    const quitHold = new deps.QuitHold({
      warn: (shown) => deps.sendTo(context, { type: 'quit', warning: shown }),
      quit: deps.quitApp,
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout)
    })
    // A window that loses the keyboard cannot hear the key come up; treating that as a release is what
    // stops the warning outliving the gesture and the timer quitting after the user looked away.
    win.on('blur', () => quitHold.release())
    const onActionKey = (id: ActionId, phase: 'down' | 'up'): boolean => {
      if (id !== 'app:quit') return false
      // The menu's Quit and the palette's row quit at once; this branch is only the key. With the warning
      // switched off, the key is that same deliberate choice.
      if (deps.settings()?.getBehaviour().warnBeforeQuit !== true) {
        if (phase === 'down') deps.quitApp()
        return true
      }
      if (phase === 'down') quitHold.press()
      else quitHold.release()
      return true
    }
    try {
      context.shortcuts = deps.registerShortcuts(win, deps.actions, deps.keyOverrides(), onActionKey)
    } catch {
      // A hand-edited keybindings.json can hold two actions on one key; registerShortcuts refuses
      // that map. The window must still open with the table's own keys, and Settings still reads the
      // stored overrides so the conflicting rows can be shown and fixed or reset (#257 C3).
      context.shortcuts = deps.registerShortcuts(win, deps.actions, {}, onActionKey)
    }
    // Tabs are WebContentsViews, and a view sees keys only through this window's binder.
    manager.setShortcutBinder(context.shortcuts)
  }

  // Two links in the shell (the market's source, the update feed) ask for a new window. Electron's
  // default would open a second BrowserWindow that inherits this window's webPreferences - including
  // the preload bridge - and hand `window.aster` to whatever site the link names. The same routing as
  // a page's link keeps one navigation model and one trust boundary.
  win.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) deps.handleWindowOpen(context, details.url, details.disposition)
    return { action: 'deny' }
  })

  // The shell pages all carry the privileged preload, so the only document this webContents may
  // navigate to is the renderer it was created for. A web link goes through the same routing as the
  // popup handler above (`foreground-tab` is what a plain link click reports there; the router still
  // decides by window kind and the new-window setting). `loadURL`/`loadFile` below are programmatic
  // and do not emit these events, so the initial load is unaffected.
  const devUrl = deps.rendererUrl()
  const navigationLock: ShellNavigationLock = {
    kind,
    renderer: deps.paths.renderer,
    littleRenderer: deps.paths.littleRenderer,
    ...(devUrl === undefined ? {} : { devUrl })
  }
  const guardShellNavigation = (details: { preventDefault(): void; url: string }): void => {
    const decision = decideShellNavigation(navigationLock, details.url)
    if (decision === 'allow') return
    details.preventDefault()
    if (decision === 'external') deps.handleWindowOpen(context, details.url, 'foreground-tab')
  }
  win.webContents.on('will-navigate', (details) => guardShellNavigation(details))
  win.webContents.on('will-redirect', (details) => guardShellNavigation(details))
  win.webContents.on('will-frame-navigate', (details) => {
    // This event also fires for the main frame, which the two listeners above already judge; calling
    // handleWindowOpen twice would open two tabs for one link.
    if (details.isMainFrame) return
    guardShellNavigation(details)
  })
  // The privileged preload runs in this window, so its webContents is the one sender the IPC gate
  // admits for these documents; the same navigation lock decides which URL is still one of ours.
  const unregisterSurface = deps.registerIpcSurface(win.webContents.id, {
    role: kind === 'little' ? 'little' : 'shell',
    allowsUrl: (url) => decideShellNavigation(navigationLock, url) === 'allow'
  })
  win.webContents.once('destroyed', unregisterSurface)
  if (devUrl) {
    const base = devUrl.endsWith('/') ? devUrl : `${devUrl}/`
    void win.loadURL(kind === 'little' ? new URL('little.html', base).toString() : base)
  } else {
    void win.loadFile(kind === 'little' ? deps.paths.littleRenderer : deps.paths.renderer)
  }

  return context
}
