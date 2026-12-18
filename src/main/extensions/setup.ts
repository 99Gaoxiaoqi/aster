/**
 * Extension support, once per process.
 *
 * The composition root owns the window, the stores and the two module-level pointers (`extensions`
 * and `extensionShims`) because pages and window callbacks read them after startup. This module owns
 * the one-time wiring: build the manager and shims, snapshot them, then start the library. A failure
 * is reported as state rather than thrown, because extensions failing must not become a browser that
 * will not open.
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import type { BrowserWindow, DownloadItem, Session } from 'electron'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'

import type { BookmarkStore } from '../bookmark-store'
import type { BrowserManager } from '../browser-manager'
import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import type { DownloadStore } from '../download-store'
import type { DnrManager } from './dnr/manager'
import { ExtensionManager } from './manager'
import { ExtensionShims } from './shims'
import { ExtensionProxy, createFileProxyStore, proxyScopeOf } from './extension-proxy'
import { applyProxyRules, setExtensionProxyController } from '../proxy-bridge'
import { setExtensionAuthProvider } from '../auth-runtime'
import { PROXY_DEFAULTS } from '../proxy'
import type { ExtensionManagerLike, ShimsHost } from './shims-host'
import { ProfileExtensionManager, setProfileExtensionFactory } from './profile-extensions'
import { installExtensionTabRouter, registerExtensionRuntime } from './runtime-registry'
import { SidePanels } from './side-panels'
import { splitSyncStorage } from './sync-storage'
import { removeStorePackage, setupExtensionSupport } from './host'
import type { HistoryStore } from '../history-store'
import type { SettingsStore } from '../settings-store'
import type { ExtensionPrompt, ExtensionResult } from '../../shared/extensions'
import { setExtensionTabs } from '../browser-manager'

export interface ExtensionSetupDeps {
  browser: () => BrowserManager | null
  mainWindow: () => BrowserWindow | null
  pageSession: Session
  userDataDir: string
  preloadShimPath: string
  dnr: DnrManager | null
  bookmarks: BookmarkStore | null
  history: HistoryStore | null
  downloads: DownloadStore | null
  settings: SettingsStore | null
  startExtensionDownload: (url: string) => string | null
  liveDownload: (id: string) => DownloadItem | undefined
  applyProxyToSessions: (saved: ReturnType<SettingsStore['setProxy']>) => void
  askExtensionPrompt: (prompt: ExtensionPrompt) => Promise<boolean>
  reportExtensionResult: (result: ExtensionResult) => void
  broadcastExtensionState: () => void
  extensionShims: () => ExtensionShims | null
  installingExtension: () => { id: string; name: string } | null
  setInstallingExtension: (value: { id: string; name: string } | null) => void
  setExtensions: (value: ExtensionManager | null) => void
  setExtensionShims: (value: ExtensionShims | null) => void
  setExtensionError: (value: string | null) => void
  setExtensionTabs: typeof setExtensionTabs
}

interface ProfileExtensionRuntime {
  profileId: string
  session: Session
  manager: ProfileExtensionManager
  shims: ExtensionShims
  library: ElectronChromeExtensions
}

const createShimsHost = (input: {
  deps: ExtensionSetupDeps
  session: Session
  manager: ExtensionManagerLike
  profileId: string
  extensionsFolder: string
  sidePanel?: ShimsHost['sidePanel']
  controller?: ExtensionProxy
}): ShimsHost => {
  const { deps, session, manager, profileId, extensionsFolder, sidePanel, controller } = input
  return {
    session,
    manager,
    extensionsFolder,
    ...(sidePanel === undefined ? {} : { sidePanel }),
    askPermission: (caller, missing) =>
      deps.askExtensionPrompt({
        id: randomUUID(),
        name: caller.manifest.name ?? caller.extensionId,
        version: caller.manifest.version ?? '',
        description: '',
        permissions: missing.permissions,
        sites: missing.origins,
        source: 'permission',
        kind: 'permission'
      }),
    ...(deps.dnr === null ? {} : { dnr: { call: (id, method, args) => deps.dnr!.call(id, method, args) } }),
    bookmarks: () => deps.bookmarks?.list() ?? [],
    addBookmark: (url, title) => deps.bookmarks?.add(url, title) ?? null,
    renameBookmark: (url, title) => deps.bookmarks?.rename(url, title) ?? null,
    removeBookmark: (url) => deps.bookmarks?.remove(url) ?? false,
    history: () => deps.history?.all() ?? [],
    addVisit: (url) => deps.history?.append({ title: '', url }),
    removeVisits: (match) => deps.history?.removeWhere(match) ?? 0,
    clearHistory: () => deps.history?.clear(),
    closedTabs: () =>
      (deps.browser()?.closedStackSnapshot() ?? [])
        .filter((entry) => !entry.private && entry.profileId === profileId)
        .map((entry) => ({ url: entry.url, title: entry.title, closedAt: entry.closedAt })),
    restoreClosed: (url) => {
      deps.browser()?.createTab({ url, active: true }, profileId)
      deps.browser()?.forgetClosed(url)
    },
    tabs: {
      forWebContents: (id) => {
        const tab = deps.browser()?.tabForWebContents(id) ?? null
        return tab !== null && (tab.profileId ?? DEFAULT_PROFILE_ID) === profileId ? tab : null
      },
      list: () =>
        (deps.browser()?.listTabs() ?? []).filter(
          (tab) => (tab.profileId ?? DEFAULT_PROFILE_ID) === profileId
        ),
      groups: () => deps.browser()?.listGroups() ?? [],
      visible: (id) => deps.browser()?.groupVisible(id) ?? false,
      createGroup: (name, color) => deps.browser()?.createGroup(name, color) ?? null,
      assignGroup: (ids, groupId) => deps.browser()?.assignGroup(ids, groupId) ?? false,
      renameGroup: (id, name) => deps.browser()?.renameGroup(id, name) ?? [],
      setGroupColor: (id, color) => deps.browser()?.setGroupColor(id, color) ?? [],
      setGroupCollapsed: (id, collapsed) => deps.browser()?.setGroupCollapsed(id, collapsed) ?? []
    },
    windowId: () => deps.mainWindow()?.id ?? 0,
    ...(controller === undefined
      ? {}
      : {
          proxy: {
            get: (extensionId) => controller.get(extensionId),
            set: (extensionId, next, scope) => {
              const valid = proxyScopeOf(scope)
              if (valid === null) throw new Error('Invalid proxy scope.')
              controller.set(extensionId, next, valid)
              return true
            },
            clear: (extensionId, scope) => {
              const valid = proxyScopeOf(scope)
              if (valid === null) throw new Error('Invalid proxy scope.')
              controller.clear(extensionId, valid)
              return true
            }
          }
        }),
    downloads: {
      list: () => deps.downloads?.list() ?? [],
      get: (id) => deps.downloads?.get(id),
      start: (url) => deps.startExtensionDownload(url),
      pause: (id) => {
        const item = deps.liveDownload(id)
        if (item === undefined) return false
        item.pause()
        return true
      },
      resume: (id) => {
        const item = deps.liveDownload(id)
        if (item === undefined) return false
        item.resume()
        return true
      },
      cancel: (id) => {
        const item = deps.liveDownload(id)
        if (item === undefined) return false
        item.cancel()
        return true
      },
      remove: (id) => deps.downloads?.remove(id) ?? false,
      markRemoved: (id) => deps.downloads?.update(id, { removed: true }) !== undefined
    }
  }
}

export async function setUpExtensions(deps: ExtensionSetupDeps): Promise<void> {
  const browser = deps.browser()
  if (browser === null) return
  const target = deps.pageSession
  // Before the store library loads any extension: pre-split sync data still lives in the local area.
  try {
    splitSyncStorage(target.storagePath ?? '')
  } catch (error) {
    console.warn('[extensions] sync storage repair failed', error)
  }
  const extensionsPath = join(deps.userDataDir, 'Extensions')
  const profileRuntimes = new Map<string, ProfileExtensionRuntime>()
  const controller = new ExtensionProxy({
    store: createFileProxyStore(join(deps.userDataDir, 'extension-proxy.json')),
    isLoaded: (id) => {
      const inDefault = target.extensions.getExtension(id)
      if (inDefault !== null && inDefault !== undefined) return true
      for (const runtime of profileRuntimes.values()) {
        const loaded = runtime.session.extensions.getExtension(id)
        if (loaded !== null && loaded !== undefined) return true
      }
      return false
    },
    apply: applyProxyRules,
    baselineSettings: () => deps.settings?.getProxy() ?? PROXY_DEFAULTS
  })
  setExtensionProxyController(controller)
  const manager = new ExtensionManager(
    join(deps.userDataDir, 'extensions.json'),
    { extensions: target.extensions },
    {
      changed: () => {
        deps.extensionShims()?.extensionsChanged()
        void syncProfileRuntimes()
        deps.broadcastExtensionState()
      },
      removed: (id) => {
        controller.forget(id)
        deps.extensionShims()?.extensionsChanged()
        void syncProfileRuntimes()
      },
      removeStorePackage: removeStorePackage(target, extensionsPath)
    }
  )
  const defaultSidePanels = new SidePanels({
    session: target,
    window: deps.mainWindow,
    browser: deps.browser,
    profileId: DEFAULT_PROFILE_ID
  })
  const shims = new ExtensionShims(
    createShimsHost({
      deps,
      session: target,
      manager,
      profileId: DEFAULT_PROFILE_ID,
      extensionsFolder: extensionsPath,
      sidePanel: { call: (extensionId, method, args) => defaultSidePanels.call(extensionId, method, args) },
      controller
    })
  )
  deps.setExtensions(manager)
  deps.setExtensionShims(shims)
  setExtensionAuthProvider((challenge, session) => ExtensionShims.askAuthForSession(session, challenge))
  shims.groupsChanged(browser.listGroups(), true)
  shims.downloadsChanged(true)
  if (process.env.ASTER_TEST_HOOKS === '1') {
    target.serviceWorkers.on('console-message', (_event, details) => {
      console.log(`[extension-sw] ${details.message}`)
    })
  }
  try {
    const library = await setupExtensionSupport({
      session: target,
      extensionsPath,
      manager,
      shims,
      shimPreload: deps.preloadShimPath,
      confirm: deps.askExtensionPrompt,
      failed: (result) => {
        deps.setInstallingExtension(null)
        deps.reportExtensionResult(result)
      },
      started: (id, name) => {
        deps.setInstallingExtension({ id, name })
        deps.broadcastExtensionState()
      },
      createTab: async (details) => {
        const tab = deps.browser()?.createTab({
          ...(details.url === undefined ? {} : { url: details.url }),
          active: details.active ?? true
        })
        const contents = tab === undefined ? null : deps.browser()?.webContentsOf(tab.id) ?? null
        const mainWindow = deps.mainWindow()
        if (contents === null || contents === undefined || mainWindow === null) {
          throw new Error('The tab could not be opened.')
        }
        return [contents, mainWindow]
      },
      selectTab: (contents) => {
        const id = deps.browser()?.tabIdOfWebContents(contents.id)
        if (id !== null && id !== undefined) deps.browser()?.activate(id)
      },
      removeTab: (contents) => {
        const id = deps.browser()?.tabIdOfWebContents(contents.id)
        if (id !== null && id !== undefined) deps.browser()?.closeTab(id)
      },
      windowOf: (window) => {
        const mainWindow = deps.mainWindow()
        return mainWindow !== null && window === mainWindow ? mainWindow : undefined
      }
    })
    registerExtensionRuntime(target, library, shims)
    installExtensionTabRouter(deps.setExtensionTabs)
    target.extensions.on('extension-loaded', (_event, extension) => {
      const installing = deps.installingExtension()
      if (installing !== null && installing.id === extension.id) {
        deps.setInstallingExtension(null)
        deps.reportExtensionResult({ code: 'added', name: installing.name })
      }
      controller.loaded(extension.id)
      deps.extensionShims()?.extensionsChanged()
      void syncProfileRuntimes()
      deps.broadcastExtensionState()
    })
    target.extensions.on('extension-unloaded', (_event, extension) => {
      // Electron emits this event while getExtension(id) still returns the extension, so sync()
      // would see it as loaded and re-apply its proxy. Suspend the extension by the event's id
      // immediately; extension-loaded clears the suspension when it is enabled again.
      controller.unloaded(extension.id)
      deps.extensionShims()?.extensionsChanged()
      void syncProfileRuntimes()
      deps.broadcastExtensionState()
    })
    controller.prune(new Set(manager.list().map((row) => row.id)))
    controller.sync()
    setProfileExtensionFactory(createProfileRuntime)
  } catch (error) {
    setExtensionAuthProvider(null)
    setExtensionProxyController(null)
    deps.setExtensionError(error instanceof Error ? error.message : String(error))
    console.error('[extensions] support could not start', error)
  }
  deps.broadcastExtensionState()
  async function syncProfileRuntime(runtime: ProfileExtensionRuntime): Promise<void> {
    for (const row of manager.list()) {
      const loaded = runtime.session.extensions.getExtension(row.id)
      if (row.enabled) {
        if (loaded !== null && loaded !== undefined) continue
        const path = manager.loadedPath(row.id)
        if (path === null) continue
        try {
          await runtime.session.extensions.loadExtension(path)
        } catch (error) {
          console.warn(`[extensions] ${row.id}: not loaded in profile`, error)
        }
      } else if (loaded !== null && loaded !== undefined) {
        runtime.session.extensions.removeExtension(row.id)
      }
    }
    runtime.shims.extensionsChanged()
  }

  async function syncProfileRuntimes(): Promise<void> {
    for (const runtime of profileRuntimes.values()) await syncProfileRuntime(runtime)
  }

  function createProfileRuntime(profileId: string, session: Session): void {
    if (profileRuntimes.has(profileId)) return
    try {
      splitSyncStorage(session.storagePath ?? '')
    } catch (error) {
      console.warn(`[extensions] sync storage repair failed for profile ${profileId}`, error)
    }
    const profileManager = new ProfileExtensionManager(manager, session)
    const sidePanels = new SidePanels({ session, window: deps.mainWindow, browser: deps.browser, profileId })
    const profileShims = new ExtensionShims(
      createShimsHost({
        deps,
        session,
        manager: profileManager,
        profileId,
        extensionsFolder: extensionsPath,
        sidePanel: { call: (extensionId, method, args) => sidePanels.call(extensionId, method, args) },
        controller
      })
    )
    profileShims.install(deps.preloadShimPath)
    const profileLibrary = new ElectronChromeExtensions({
      license: 'GPL-3.0',
      session,
      async createTab(raw) {
        if (raw.url !== undefined && /^file:/i.test(raw.url)) throw new Error('Extensions cannot open file URLs')
        const tab = deps.browser()?.createTab(
          {
            ...(raw.url === undefined ? {} : { url: raw.url }),
            ...(typeof raw.windowId === 'number' ? { windowId: raw.windowId } : {}),
            ...(raw.active === undefined ? {} : { active: raw.active }),
            ...(raw.index === undefined ? {} : { index: raw.index })
          },
          profileId
        )
        const contents = tab === undefined ? null : deps.browser()?.webContentsOf(tab.id) ?? null
        const mainWindow = deps.mainWindow()
        if (contents === null || contents === undefined || mainWindow === null) {
          throw new Error('The tab could not be opened.')
        }
        return [contents, mainWindow]
      },
      selectTab(contents) {
        const id = deps.browser()?.tabIdOfWebContents(contents.id)
        if (id !== null && id !== undefined) deps.browser()?.activate(id)
      },
      removeTab(contents) {
        const id = deps.browser()?.tabIdOfWebContents(contents.id)
        if (id !== null && id !== undefined) deps.browser()?.closeTab(id)
      },
      async createWindow() {
        throw new Error('Extensions cannot open new windows in Aster yet.')
      },
      removeWindow(window) {
        if (deps.mainWindow() === window) deps.mainWindow()?.close()
      }
    })
    ElectronChromeExtensions.handleCRXProtocol(session)
    if (process.env.ASTER_TEST_HOOKS === '1') {
      session.serviceWorkers.on('console-message', (_event, details) => {
        console.log(`[extension-sw] ${details.message}`)
      })
    }
    registerExtensionRuntime(session, profileLibrary, profileShims)
    profileShims.groupsChanged(deps.browser()?.listGroups() ?? [], true)
    profileShims.downloadsChanged(true)
    const runtime: ProfileExtensionRuntime = {
      profileId,
      session,
      manager: profileManager,
      shims: profileShims,
      library: profileLibrary
    }
    profileRuntimes.set(profileId, runtime)
    void syncProfileRuntime(runtime)
  }
}
