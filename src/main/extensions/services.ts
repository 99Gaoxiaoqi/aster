/**
 * Extension state, prompts, setup and the install target.
 *
 * Moved out of `src/main/index.ts` (#151 cut 3, G3). The function bodies are the originals; the
 * composition root still owns the three pointers and the stores, and passes them in as thunks. The
 * prompt map and the timer list lived only for these functions, so they move with them.
 *
 * Why a factory rather than module-level state: `extensions`, `extensionShims` and
 * `installingExtension` are assigned in bootstrap and read by IPC and window callbacks. Keeping those
 * reads as thunks keeps one owner for each pointer; nothing here keeps a second copy.
 */

import { join } from 'node:path'
import type { BrowserWindow, Session } from 'electron'

import type { BookmarkStore } from '../bookmark-store'
import type { BrowserManager } from '../browser-manager'
import { setExtensionTabs } from '../browser-manager'
import type { DownloadRuntime } from '../downloads/install'
import type { DownloadStore } from '../download-store'
import type { HistoryStore } from '../history-store'
import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import type { SettingsStore } from '../settings-store'
import type { ExtensionManager } from './manager'
import type { DnrManager } from './dnr/manager'
import { setUpExtensions } from './setup'
import type { ExtensionShims } from './shims'
import type { ExtensionPrompt, ExtensionResult, ExtensionState } from '../../shared/extensions'
import type { InstallTarget } from './install'

/** How long an install waits for an answer before it is treated as a refusal. */
const EXTENSION_PROMPT_TIMEOUT_MS = 120_000

export interface ExtensionServiceDeps {
  io: {
    broadcast: (event: unknown) => void
    pageSession: () => Session
    startExtensionDownload: (url: string) => string | null
    applyProxyToSessions: (saved: ReturnType<SettingsStore['setProxy']>) => void
    downloadRuntime: () => DownloadRuntime
  }
  state: {
    extensionShims: { get: () => ExtensionShims | null; set: (value: ExtensionShims | null) => void }
    extensions: { get: () => ExtensionManager | null; set: (value: ExtensionManager | null) => void }
    extensionError: { get: () => string | null; set: (value: string | null) => void }
    installingExtension: {
      get: () => { id: string; name: string } | null
      set: (value: { id: string; name: string } | null) => void
    }
  }
  stores: {
    storesFor: (profileId: string) => { bookmarks: BookmarkStore }
    browser: () => BrowserManager | null
    mainWindow: () => BrowserWindow | null
    dnr: () => DnrManager | null
    bookmarks: () => BookmarkStore | null
    history: () => HistoryStore | null
    downloads: () => DownloadStore | null
    settings: () => SettingsStore | null
  }
  paths: {
    userDataDir: () => string
    preloadShimPath: string
  }
}

export interface ExtensionServices {
  mutateBookmarks: <T>(profileId: string, work: (store: BookmarkStore) => T) => T
  extensionState: () => ExtensionState
  broadcastExtensionState: () => void
  askExtensionPrompt: (prompt: ExtensionPrompt) => Promise<boolean>
  settleExtensionPrompt: (id: string, allowed: boolean) => void
  reportExtensionResult: (result: ExtensionResult) => void
  runExtensionSetup: () => Promise<void>
  extensionInstallTarget: (work: (target: InstallTarget) => Promise<ExtensionResult>) => Promise<ExtensionState>
}

export function createExtensionServices(deps: ExtensionServiceDeps): ExtensionServices {
  const { io, state, stores, paths } = deps
  const { broadcast, pageSession, startExtensionDownload, applyProxyToSessions, downloadRuntime } = io
  const { storesFor, browser, mainWindow, dnr, bookmarks, history, downloads, settings } = stores
  const { userDataDir, preloadShimPath } = paths
  const extensionShims = state.extensionShims.get
  const extensions = state.extensions.get
  const extensionError = state.extensionError.get
  const installingExtension = state.installingExtension.get
  const setExtensionShims = state.extensionShims.set
  const setExtensions = state.extensions.set
  const setExtensionError = state.extensionError.set
  const setInstallingExtension = state.installingExtension.set

  const promptTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let activeExtensionPrompt: ExtensionPrompt | null = null
  const pendingExtensionPrompts = new Map<string, (allowed: boolean) => void>()

  /**
   * Run a bookmark mutation and tell extension listeners what changed.
   *
   * The extension listeners belong to Default's session, so only Default's bookmarks produce their events:
   * telling an extension about a row from another profile would hand it a url it cannot otherwise read.
   */
  const mutateBookmarks = <T>(profileId: string, work: (store: BookmarkStore) => T): T => {
    const store = storesFor(profileId).bookmarks
    const before = profileId === DEFAULT_PROFILE_ID ? store.list() : []
    const result = work(store)
    if (profileId === DEFAULT_PROFILE_ID) extensionShims()?.bookmarksChanged(before)
    return result
  }

  const extensionState = (): ExtensionState => ({
    available: extensionError() === null && extensions() !== null,
    error: extensionError(),
    list: extensions()?.list() ?? [],
    prompt: activeExtensionPrompt,
    installing: installingExtension()
  })

  const broadcastExtensionState = (): void => {
    broadcast({ type: 'extensions', state: extensionState() })
  }

  /**
   * Ask before an extension is installed, and wait for the shell's answer.
   *
   * A prompt that is never answered becomes a refusal after two minutes: a store install that waits on a
   * closed window would otherwise leave the store page in "installing" for ever, which is the silent
   * hang this codebase treats as a defect. No answer is not a yes.
   */
  const askExtensionPrompt = (prompt: ExtensionPrompt): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      activeExtensionPrompt = prompt
      pendingExtensionPrompts.set(prompt.id, resolve)
      promptTimers.set(
        prompt.id,
        setTimeout(() => settleExtensionPrompt(prompt.id, false), EXTENSION_PROMPT_TIMEOUT_MS)
      )
      broadcastExtensionState()
    })

  const settleExtensionPrompt = (id: string, allowed: boolean): void => {
    const resolver = pendingExtensionPrompts.get(id)
    if (resolver === undefined) return
    const timer = promptTimers.get(id)
    if (timer !== undefined) clearTimeout(timer)
    promptTimers.delete(id)
    pendingExtensionPrompts.delete(id)
    if (activeExtensionPrompt?.id === id) activeExtensionPrompt = null
    resolver(allowed)
    broadcastExtensionState()
  }

  /** The result of an install, for the surface that asked and for anyone watching the list. */
  const reportExtensionResult = (result: ExtensionResult): void => {
    broadcast({ type: 'extensionResult', result })
    broadcastExtensionState()
  }

  /**
   * Extension support for the browsing session, and only that session.
   *
   * A private tab lives in its own session created in `browser-manager.ts`; it is never passed here, no
   * preload is registered on it, and no extension is loaded in it. Chrome's incognito behaves the same
   * way by default, and nothing in this build offers to turn extensions on for a private page.
   */
  const runExtensionSetup = (): Promise<void> =>
    setUpExtensions({
      browser,
      mainWindow,
      pageSession: pageSession(),
      userDataDir: userDataDir(),
      preloadShimPath,
      dnr: dnr(),
      bookmarks: bookmarks(),
      history: history(),
      downloads: downloads(),
      settings: settings(),
      startExtensionDownload,
      liveDownload: (id) => downloadRuntime().live(id),
      applyProxyToSessions,
      askExtensionPrompt,
      reportExtensionResult,
      broadcastExtensionState,
      extensionShims,
      installingExtension,
      setInstallingExtension,
      setExtensions,
      setExtensionShims,
      setExtensionError,
      setExtensionTabs
    })

  /** The install target the IPC handlers share: one window, one manager, one Extensions folder. */
  const extensionInstallTarget = async (
    work: (target: InstallTarget) => Promise<ExtensionResult>
  ): Promise<ExtensionState> => {
    const manager = extensions()
    if (manager === null) {
      reportExtensionResult({ code: 'failed', detail: extensionError() ?? 'Extensions are not available.' })
      return extensionState()
    }
    const target = {
      manager,
      session: { extensions: pageSession().extensions },
      extensionsPath: join(userDataDir(), 'Extensions'),
      confirm: askExtensionPrompt,
      window: mainWindow()
    }
    try {
      reportExtensionResult(await work(target))
    } catch (error) {
      reportExtensionResult({
        code: 'failed',
        detail: error instanceof Error ? error.message : String(error)
      })
    }
    return extensionState()
  }

  return {
    mutateBookmarks,
    extensionState,
    broadcastExtensionState,
    askExtensionPrompt,
    settleExtensionPrompt,
    reportExtensionResult,
    runExtensionSetup,
    extensionInstallTarget
  }
}

export { ensureProfileExtensions } from './profile-extensions'
