/**
 * Extension support, once per process.
 *
 * The composition root owns the window, the stores and the two module-level pointers (`extensions`
 * and `extensionShims`) because pages and window callbacks read them after startup. This module owns
 * the one-time wiring: build the manager and shims, snapshot them, then start the library. A failure
 * is reported as state rather than thrown, because extensions failing must not become a browser that
 * will not open.
 */
import { join } from 'node:path'

import type { BrowserWindow, DownloadItem, Session } from 'electron'

import type { BookmarkStore } from '../bookmark-store'
import type { BrowserManager } from '../browser-manager'
import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import type { DownloadStore } from '../download-store'
import type { DnrManager } from './dnr/manager'
import { ExtensionManager } from './manager'
import { ExtensionShims } from './shims'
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

export async function setUpExtensions(deps: ExtensionSetupDeps): Promise<void> {
  const browser = deps.browser()
  if (browser === null) return
  const target = deps.pageSession
  const extensionsPath = join(deps.userDataDir, 'Extensions')
  const manager = new ExtensionManager(
    join(deps.userDataDir, 'extensions.json'),
    { extensions: target.extensions },
    {
      changed: () => {
        deps.extensionShims()?.extensionsChanged()
        deps.broadcastExtensionState()
      },
      removed: () => deps.extensionShims()?.extensionsChanged(),
      removeStorePackage: removeStorePackage(target, extensionsPath)
    }
  )
  const shims = new ExtensionShims({
    session: target,
    manager,
    ...(deps.dnr === null ? {} : { dnr: { call: (id, method, args) => deps.dnr!.call(id, method, args) } }),
    bookmarks: () => deps.bookmarks?.list() ?? [],
    addBookmark: (url, title) => deps.bookmarks?.add(url, title) ?? null,
    renameBookmark: (url, title) => deps.bookmarks?.rename(url, title) ?? null,
    removeBookmark: (url) => deps.bookmarks?.remove(url) ?? false,
    history: () => deps.history?.all() ?? [],
    addVisit: (url) => deps.history?.append({ title: '', url }),
    removeVisits: (match) => deps.history?.removeWhere(match) ?? 0,
    clearHistory: () => deps.history?.clear(),
    // A private page's url stays out of extension reach: the closed stack outlives the tab, and an
    // extension listing recently closed tabs is exactly the reader that would otherwise publish it.
    closedTabs: () =>
      (deps.browser()?.closedStackSnapshot() ?? [])
        .filter((entry) => !entry.private && entry.profileId === DEFAULT_PROFILE_ID)
        .map((entry) => ({ url: entry.url, title: entry.title, closedAt: entry.closedAt })),
    restoreClosed: (url) => {
      deps.browser()?.createTab({ url, active: true })
      deps.browser()?.forgetClosed(url)
    },
    tabs: {
      forWebContents: (id) => deps.browser()?.tabForWebContents(id) ?? null,
      // Extensions live in Default's session, so they see Default's tabs only. A page from another
      // profile is not a tab an extension may name, list or observe - that isolation is the point.
      list: () =>
        (deps.browser()?.listTabs() ?? []).filter(
          (tab) => (tab.profileId ?? DEFAULT_PROFILE_ID) === DEFAULT_PROFILE_ID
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
    ...(deps.settings === null
      ? {}
      : {
          proxy: {
            get: () => deps.settings!.getProxy(),
            set: (next) => {
              const saved = deps.settings!.setProxy(next)
              // Applying on this path too: an extension's choice that only reached the file would
              // look saved and change nothing until the next restart.
              deps.applyProxyToSessions(saved)
              return saved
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
      remove: (id) => deps.downloads?.remove(id) ?? false
    }
  })
  deps.setExtensions(manager)
  deps.setExtensionShims(shims)
  // Snapshot before any extension loads, so the first real change is the first event they hear:
  // groups and downloads that already existed are not news to an extension that just started.
  shims.groupsChanged(browser.listGroups(), true)
  shims.downloadsChanged(true)
  if (process.env.ASTER_TEST_HOOKS === '1') {
    // A service worker's console is otherwise invisible in main. Off by default, like every other
    // test hook in this build: it exists so a runtime check can read what an extension printed.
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
    deps.setExtensionTabs({
      addTab: (contents, window) => library.addTab(contents, window),
      removeTab: (contents) => library.removeTab(contents),
      selectTab: (contents) => library.selectTab(contents),
      tabClosed: () => deps.extensionShims()?.closedChanged()
    })
    // The store library loads and unloads extensions by itself (an install from the page, an update):
    // settings has to hear about those, and `chrome.management` listeners get onInstalled/onUninstalled.
    target.extensions.on('extension-loaded', (_event, extension) => {
      // The store library gives no completion callback, so the extension arriving is the completion.
      const installing = deps.installingExtension()
      if (installing !== null && installing.id === extension.id) {
        deps.setInstallingExtension(null)
        deps.reportExtensionResult({ code: 'added', name: installing.name })
      }
      deps.extensionShims()?.extensionsChanged()
      deps.broadcastExtensionState()
    })
    target.extensions.on('extension-unloaded', () => {
      deps.extensionShims()?.extensionsChanged()
      deps.broadcastExtensionState()
    })
  } catch (error) {
    // Extensions failing to start must not be a browser that will not open; it is said in settings.
    deps.setExtensionError(error instanceof Error ? error.message : String(error))
    console.error('[extensions] support could not start', error)
  }
  deps.broadcastExtensionState()
}
