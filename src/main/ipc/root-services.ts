/**
 * The narrow face of the composition root that every IPC assembly gets.
 *
 * Why this file exists: `registerIpc()` today hands each family a slice of the root as an inline
 * object literal, and the slices overlap. Counting the root-level names each call actually takes,
 * 65 names are in use, but only nine of them are shared by more than one subsystem - settings,
 * broadcast, browser, contextOfEvent, managerOfTab, windows, agent, activityRuntime, siteSearch.
 * Every other name belongs to exactly one family. Once the 50 calls are grouped into assemblies,
 * those nine are the only thing the assemblies have in common, so they get a name and a type here
 * instead of being re-listed (and re-derived) in six deps interfaces.
 *
 * Two derived members ride along, and they are the reason this file is worth writing before the
 * first cut: `browserFor` and `windowFor` are the same two fallbacks every family needs
 * (`contextOfEvent(event)?.browser ?? browser`, `?.win ?? mainWindow`). Six assemblies deriving them
 * privately would be six copies of a rule that is easy to get subtly wrong - one of them will read
 * `browser` at construction time and serve a stale manager forever.
 *
 * Why not an object of values: every source below except `broadcast`, `contextOfEvent`,
 * `managerOfTab` and `windows` is a module-level `let` in the root that is assigned during
 * `bootstrap()` and reassigned later - `browser` is replaced when the primary window closes and when a
 * new one is created (`index.ts`, `onMainWindowClosed` and `openRegularWindow`). A snapshot taken inside
 * `registerIpc()` would be right for a moment and then stale: the assemblies would keep serving the
 * manager of a window that has since closed. A snapshot at module scope would be worse - that runs
 * before `bootstrap` assigns anything, so every member would be `null`. So the five `read` entries are
 * thunks and the returned object exposes them as getters: `makeRootServices` is called once, the values
 * are read at every use.
 *
 * Does not own: the lifecycle of anything it exposes. It reads the root; it never constructs, starts
 * or tears down a store. Nothing here may import `../index` - that would close a cycle, and the
 * point of the face is that the root depends on nothing in `ipc/`, not the other way round.
 *
 * Registration: constructed inside `registerIpc()` and passed to assemblies; not used by the page
 * handlers in the root, which already have these names in scope.
 */

import type { BrowserWindow } from 'electron'

import type { AgentHost } from '../agent-host'
import type { ActivityRuntime } from '../activity-runtime'
import type { BrowserManager } from '../browser-manager'
import type { SettingsStore } from '../settings-store'
import type { SiteSearchStore } from '../site-search-store'
import type { WindowContext } from '../window/create'
import type { WindowRegistry } from '../window-registry'

/** What an assembly may ask the root for. Read-only: nothing here writes. */
export interface RootServices {
  readonly broadcast: (event: unknown) => void
  readonly settings: SettingsStore | null
  readonly browser: BrowserManager | null
  readonly managerOfTab: (tabId: number) => BrowserManager | null
  readonly contextOfEvent: (event: Electron.IpcMainInvokeEvent) => WindowContext | null
  readonly agent: AgentHost | null
  readonly windows: WindowRegistry<WindowContext>
  readonly activityRuntime: ActivityRuntime | null
  readonly siteSearch: SiteSearchStore | null
  /** The manager a page's IPC came from, falling back to the primary window's. */
  readonly browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
  /** The window a page's IPC came from, falling back to the primary window. */
  readonly windowFor: (event: Electron.IpcMainInvokeEvent) => BrowserWindow | null
}

/** Root values that are assigned during bootstrap and may be reassigned later. */
export interface RootReadings {
  readonly settings: () => SettingsStore | null
  readonly browser: () => BrowserManager | null
  readonly agent: () => AgentHost | null
  readonly activityRuntime: () => ActivityRuntime | null
  readonly siteSearch: () => SiteSearchStore | null
  /** Not exposed as a member: it exists only to derive `windowFor`. */
  readonly mainWindow: () => BrowserWindow | null
}

/** Root values that are created once and never replaced. */
export interface RootLive {
  readonly broadcast: (event: unknown) => void
  readonly contextOfEvent: (event: Electron.IpcMainInvokeEvent) => WindowContext | null
  readonly managerOfTab: (tabId: number) => BrowserManager | null
  readonly windows: WindowRegistry<WindowContext>
}

export interface RootSources {
  readonly read: RootReadings
  readonly live: RootLive
}

/**
 * Builds the face. Called once per `registerIpc()`; every member except the two derived ones is a
 * getter, so a value assigned after this call is the value the assemblies see.
 */
export function makeRootServices({ read, live }: RootSources): RootServices {
  const browserFor = (event: Electron.IpcMainInvokeEvent): BrowserManager | null =>
    live.contextOfEvent(event)?.browser ?? read.browser()
  const windowFor = (event: Electron.IpcMainInvokeEvent): BrowserWindow | null =>
    live.contextOfEvent(event)?.win ?? read.mainWindow()
  return {
    broadcast: live.broadcast,
    managerOfTab: live.managerOfTab,
    contextOfEvent: live.contextOfEvent,
    windows: live.windows,
    browserFor,
    windowFor,
    get settings() {
      return read.settings()
    },
    get browser() {
      return read.browser()
    },
    get agent() {
      return read.agent()
    },
    get activityRuntime() {
      return read.activityRuntime()
    },
    get siteSearch() {
      return read.siteSearch()
    }
  }
}
