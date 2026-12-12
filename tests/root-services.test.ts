/**
 * @kind regression
 *
 * #114 step 1: the nine root names every subsystem shares, plus the two derivations, get a name and a
 * type instead of being re-listed in six deps interfaces.
 *
 * What each check is for - every one of them fails on a shape this file exists to prevent:
 *
 *   R1 "a getter, not a snapshot". Every member below except four is a module-level `let` in the root:
 *      assigned during `bootstrap()`, and `browser` is reassigned on window close and on window create.
 *      A face built from values would hand the assemblies `null` (it is constructed before bootstrap
 *      assigns anything) or a dead manager. So the source is reassigned *after* construction and read
 *      back through the face.
 *   R2 "one derivation, not six". `browserFor`/`windowFor` are the `?? browser` / `?? mainWindow`
 *      fallbacks. If they were not here, each assembly would write its own copy, and the copy inside a
 *      `create<Family>` call would capture the root's `let` at construction time.
 *   R3 "the width is a decision". `Object.keys` pins the eleven members, so a twelfth is an edit to this
 *      test rather than a silent widening of what every assembly is handed.
 *
 * Not covered: that the root passes the right five sources. That is a line in `index.ts`, and the gate
 * that watches it is the frozen composition-root reading - this file cannot see it.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { makeRootServices } from '../src/main/ipc/root-services.js'
import type { RootSources } from '../src/main/ipc/root-services.js'
import type { AgentHost } from '../src/main/agent-host.js'
import type { ActivityRuntime } from '../src/main/activity-runtime.js'
import type { BrowserManager } from '../src/main/browser-manager.js'
import type { SettingsStore } from '../src/main/settings-store.js'
import type { SiteSearchStore } from '../src/main/site-search-store.js'
import type { WindowContext } from '../src/main/window/create.js'
import { WindowRegistry } from '../src/main/window-registry.js'

/** The root values, mutable so the test can reassign them the way the root does. */
interface Holder {
  settings: SettingsStore | null
  browser: BrowserManager | null
  agent: AgentHost | null
  activityRuntime: ActivityRuntime | null
  siteSearch: SiteSearchStore | null
  mainWindow: { id: number } | null
}

const fake = <T>(label: string): T => ({ label }) as unknown as T

const windowOf = (label: string): WindowContext => ({ label }) as unknown as WindowContext

interface Built {
  readonly root: ReturnType<typeof makeRootServices>
  readonly holder: Holder
  readonly broadcast: (event: unknown) => void
  readonly managerOfTab: (tabId: number) => BrowserManager | null
  readonly windows: WindowRegistry<WindowContext>
  /** Set by a test to decide what `contextOfEvent` answers. */
  readonly context: { answer: WindowContext | null }
}

const build = (): Built => {
  const holder: Holder = {
    settings: null,
    browser: null,
    agent: null,
    activityRuntime: null,
    siteSearch: null,
    mainWindow: null
  }
  const broadcast = (_event: unknown): void => {}
  const managerOfTab = (_tabId: number): BrowserManager | null => null
  const windows = new WindowRegistry<WindowContext>()
  const context: { answer: WindowContext | null } = { answer: null }
  const sources: RootSources = {
    read: {
      settings: () => holder.settings,
      browser: () => holder.browser,
      agent: () => holder.agent,
      activityRuntime: () => holder.activityRuntime,
      siteSearch: () => holder.siteSearch,
      mainWindow: () => holder.mainWindow as unknown as Electron.BrowserWindow | null
    },
    live: { broadcast, contextOfEvent: () => context.answer, managerOfTab, windows }
  }
  return { root: makeRootServices(sources), holder, broadcast, managerOfTab, windows, context }
}

const event = {} as Electron.IpcMainInvokeEvent

test('every reading is a getter: a value assigned after the face is built is the value read', () => {
  const { root, holder } = build()
  assert.equal(root.settings, null, 'a face built before bootstrap must read null, not a stale copy')

  const first = fake<SettingsStore>('settings-1')
  const second = fake<SettingsStore>('settings-2')
  holder.settings = first
  assert.equal(root.settings, first)
  holder.settings = second
  assert.equal(root.settings, second, 'a snapshot would still answer the first value here')

  const managerA = fake<BrowserManager>('browser-A')
  const managerB = fake<BrowserManager>('browser-B')
  holder.browser = managerA
  assert.equal(root.browser, managerA)
  // `browser` really is reassigned at runtime - browser-manager close and window create both write it.
  holder.browser = managerB
  assert.equal(root.browser, managerB, 'the stale-manager shape this file exists to prevent')
})

test('the four live members are the objects they were given, not copies', () => {
  const { root, broadcast, managerOfTab, windows } = build()
  assert.equal(root.broadcast, broadcast)
  assert.equal(root.managerOfTab, managerOfTab)
  assert.equal(root.windows, windows)
})

test('agent, activityRuntime and siteSearch follow the root too', () => {
  const { root, holder } = build()
  const host = fake<AgentHost>('agent')
  const runtime = fake<ActivityRuntime>('activity')
  const search = fake<SiteSearchStore>('site-search')
  holder.agent = host
  holder.activityRuntime = runtime
  holder.siteSearch = search
  assert.equal(root.agent, host)
  assert.equal(root.activityRuntime, runtime)
  assert.equal(root.siteSearch, search)
})

test('browserFor answers from the event when it has a context, and from the primary window otherwise', () => {
  const { root, holder, context } = build()
  const primary = fake<BrowserManager>('primary')
  const fromContext = fake<BrowserManager>('from-context')
  holder.browser = primary

  assert.equal(root.browserFor(event), primary, 'no context means the primary manager')

  holder.browser = fake<BrowserManager>('primary-2')
  assert.equal(root.browserFor(event), holder.browser, 'the fallback must read the current browser')

  context.answer = { browser: fromContext } as unknown as WindowContext
  assert.equal(root.browserFor(event), fromContext, 'a context wins over the fallback')
})

test('windowFor has the same two branches, against mainWindow', () => {
  const { root, holder, context } = build()
  const main = { id: 1 }
  holder.mainWindow = main
  assert.equal(root.windowFor(event), main, 'no context means the primary window')

  const fromContext = { id: 2 }
  context.answer = { win: fromContext } as unknown as WindowContext
  assert.equal(root.windowFor(event), fromContext, 'a context wins over the fallback')
})

test('the face is eleven members wide, and the list is here so widening it is deliberate', () => {
  const { root } = build()
  assert.deepEqual(Object.keys(root).sort(), [
    'activityRuntime',
    'agent',
    'broadcast',
    'browser',
    'browserFor',
    'contextOfEvent',
    'managerOfTab',
    'settings',
    'siteSearch',
    'windowFor',
    'windows'
  ])
})

test('nothing in the face is writable', () => {
  const { root } = build()
  const descriptor = Object.getOwnPropertyDescriptor(root, 'settings')
  assert.ok(descriptor !== undefined)
  assert.equal(descriptor.set, undefined, 'the face is read-only: no assembly may replace a root value')
})
