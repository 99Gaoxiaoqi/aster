/**
 * @kind behavior
 *
 * The agent, remote access and the activity recorder address a tab by id with no window in the call.
 * The router is what makes "regular windows only" true for them; a private or Little tab that leaked
 * into `listTabs` would be readable by an external model, so this is a privacy test, not a typo test.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowserManager, PresenceResult, TabReadResult, TracedTab } from '../src/main/browser-manager.js'
import type { TabScreenshotResult } from '../src/main/page-tools.js'
import { BrowserRouter } from '../src/main/browser-router.js'
import { WindowRegistry } from '../src/main/window-registry.js'
import type { ConfirmActionRequest, ConfirmActionResult, TabInfo } from '../src/shared/types.js'

const tab = (id: number, url: string): TabInfo => ({
  id,
  title: url,
  url,
  displayUrl: url,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  agent: false,
  group: 'Workspace',
  color: '#000000',
  crashed: false,
  muted: false
})

class FakeBrowser {
  readonly tabs = new Map<number, TabInfo>()
  active: number | null = null
  opened: string[] = []

  constructor(tabs: TabInfo[], privateFlag = false) {
    for (const entry of tabs) this.tabs.set(entry.id, entry)
    this.active = tabs[0]?.id ?? null
    this.private = privateFlag
  }

  readonly private: boolean

  listTabs(): TabInfo[] {
    return [...this.tabs.values()]
  }

  activeTab(): TabInfo | null {
    return this.active === null ? null : this.tabs.get(this.active) ?? null
  }

  frontTabId(): number | null {
    return this.active
  }

  currentProfileId(): string {
    return 'default'
  }

  traceTab(id: number): TracedTab | null {
    const found = this.tabs.get(id)
    return found === undefined ? null : { id, url: found.url, title: found.title, private: this.private, agent: false }
  }

  agentDriven(): boolean {
    return false
  }

  webContentsOf(): null {
    return null
  }

  suspendIdleTabs(): number[] {
    return []
  }

  async refreshInputHolding(): Promise<void> {}

  detachProfile(): { urls: string[]; activeIndex: number } {
    return { urls: [], activeIndex: 0 }
  }

  async readTab(id?: number, maxChars = 24_000): Promise<TabReadResult> {
    const found = id === undefined ? this.activeTab() : this.tabs.get(id) ?? null
    if (found === null) throw new Error('There is no such tab.')
    return { tabId: found.id, title: found.title, url: found.url, text: 'text', truncated: false }
  }

  async screenshotTab(id?: number): Promise<TabScreenshotResult> {
    const found = id === undefined ? this.activeTab() : this.tabs.get(id) ?? null
    if (found === null) throw new Error('There is no such tab.')
    return { tabId: found.id, title: found.title, url: found.url, dataUrl: 'data:', width: 1, height: 1 }
  }

  // The router reaches the agent-tab policy through `manager.agentTabs` since #170; the fake keeps the
  // same three answers it had when they were methods of the manager.
  readonly agentTabs = {
    open: async (url: string): Promise<TabInfo> => {
      const created = tab(100 + this.opened.length, url)
      this.tabs.set(created.id, created)
      this.active = created.id
      this.opened.push(url)
      return created
    },
    navigate: async (id: number, url: string): Promise<TabInfo> => {
      const found = this.tabs.get(id)
      if (found === undefined) throw new Error('There is no such tab.')
      const next = { ...found, url }
      this.tabs.set(id, next)
      return next
    },
    close: async (id: number): Promise<{ closed: boolean }> => ({ closed: this.tabs.delete(id) })
  }

  async confirmAction(_request: ConfirmActionRequest): Promise<ConfirmActionResult> {
    return { allowed: true }
  }

  applyPresence(): PresenceResult {
    return { ok: true }
  }
}

const registryWith = (): { registry: WindowRegistry<{ browser: BrowserManager }>; regularA: FakeBrowser; regularB: FakeBrowser } => {
  const registry = new WindowRegistry<{ browser: BrowserManager }>()
  const regularA = new FakeBrowser([tab(1, 'https://a.test/')])
  const regularB = new FakeBrowser([tab(10, 'https://b.test/')])
  const privateWindow = new FakeBrowser([tab(20, 'https://private.test/')], true)
  const little = new FakeBrowser([tab(30, 'https://little.test/')])
  const add = (id: number, kind: 'regular' | 'private' | 'little', browser: FakeBrowser): void => {
    registry.add(id, kind, { browser: browser as unknown as BrowserManager })
  }
  add(1, 'regular', regularA)
  add(2, 'regular', regularB)
  add(3, 'private', privateWindow)
  add(4, 'little', little)
  return { registry, regularA, regularB }
}

test('listTabs flattens regular windows and never shows a private or Little tab', () => {
  const { registry } = registryWith()
  const router = new BrowserRouter(registry)
  assert.deepEqual(router.listTabs().map((entry) => entry.id), [1, 10])
})

test('an id in a private or Little window is not reachable, even when it is guessed', async () => {
  const { registry } = registryWith()
  const router = new BrowserRouter(registry)
  await assert.rejects(router.readTab(20), /There is no tab 20/)
  await assert.rejects(router.readTab(30), /There is no tab 30/)
  assert.deepEqual(await router.closeAgentTab(20), { closed: false })
})

test('privateTab reports a private window id, and only that', () => {
  const { registry } = registryWith()
  const router = new BrowserRouter(registry)
  // This is the fact the tool guard asks for before it says "There is no tab N." A wrong answer here
  // is silent: the guard simply falls back to the old sentence and the leak stays.
  assert.equal(router.privateTab(20), true)
  assert.equal(router.privateTab(1), false, 'a regular tab is not private')
  assert.equal(router.privateTab(30), false, 'a Little window id keeps the missing-tab wording')
  assert.equal(router.privateTab(999), false)
})

test('an explicit id is dispatched to the window that owns it', async () => {
  const { registry, regularB } = registryWith()
  const router = new BrowserRouter(registry)
  const read = await router.readTab(10)
  assert.equal(read.url, 'https://b.test/')
  assert.equal(regularB.tabs.size, 1)
})

test('no id means the active tab of the most recently focused regular window', () => {
  const { registry, regularA } = registryWith()
  const router = new BrowserRouter(registry)
  assert.equal(router.activeTab()?.id, 10)
  registry.touch(1)
  assert.equal(router.activeTab()?.id, 1)
  assert.equal(regularA.activeTab()?.id, 1)
})

test('an agent tab opens in the most recent regular window', async () => {
  const { registry, regularA, regularB } = registryWith()
  const router = new BrowserRouter(registry)
  registry.touch(1)
  await router.openAgentTab('https://new.test/')
  assert.deepEqual(regularA.opened, ['https://new.test/'])
  assert.deepEqual(regularB.opened, [])
})

test('with no regular window the router creates one through its callback', async () => {
  const registry = new WindowRegistry<{ browser: BrowserManager }>()
  const made = new FakeBrowser([])
  let created = 0
  const router = new BrowserRouter(registry, () => {
    created += 1
    registry.add(99, 'regular', { browser: made as unknown as BrowserManager })
    return made as unknown as BrowserManager
  })
  await router.openAgentTab('https://first.test/')
  assert.equal(created, 1)
  assert.deepEqual(made.opened, ['https://first.test/'])
})
