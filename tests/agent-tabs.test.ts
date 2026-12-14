/**
 * The agent's own tabs: quota, ceiling, and the three refusals.
 *
 * These three methods were the tail of `BrowserManager` until #170, where no test could reach them: a
 * live window is required to build the class. What can be reached is the policy - which is the whole
 * reason the module exists - so this file drives it against a fake port and a fake page.
 *
 * The line-by-line comparison to the moved code is in the commit. These are the ratchet.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { AgentTabs, TOTAL_AGENT_TAB_LIMIT, type AgentTabPort, type AgentTabView } from '../src/main/agent-tabs.js'
import type { CreateTabOptions, TabInfo } from '../src/shared/types.js'

interface FakePage {
  isDestroyed: () => boolean
  once: (event: string, handler: () => void) => void
  removeListener: (event: string, handler: () => void) => void
  loadURL: (url: string) => Promise<void>
  navigationHistory: { length: () => number; canGoBack: () => boolean; removeEntryAtIndex: (index: number) => void }
}

const makeView = (id: number, over: Partial<AgentTabView> = {}): AgentTabView & { failed: boolean; page: FakePage } => {
  let failed = false
  const page: FakePage = {
    isDestroyed: () => false,
    once: (_event, handler) => {
      // The navigation commits on the next tick: the manager waits for it, so the fake has to answer.
      setTimeout(handler, 0)
    },
    removeListener: () => undefined,
    loadURL: async () => undefined,
    navigationHistory: { length: () => 2, canGoBack: () => true, removeEntryAtIndex: () => undefined }
  }
  return {
    id,
    agent: true,
    owner: 'agent:1',
    webContents: page as unknown as AgentTabView['webContents'],
    markLoadFailed: () => {
      failed = true
    },
    get failed() {
      return failed
    },
    page,
    ...over
  }
}

const tabInfo = (id: number): TabInfo => ({ id }) as TabInfo

interface Harness {
  tabs: AgentTabs
  opened: Array<{ options: CreateTabOptions; profileId: string }>
  closed: number[]
  announced: number
  live: string[]
  views: Map<number, AgentTabView>
  page: FakePage
  warmStarted: number[]
}

const harness = (over: Partial<AgentTabPort> = {}): Harness => {
  const views = new Map<number, AgentTabView>()
  const opened: Harness['opened'] = []
  const closed: number[] = []
  const live: string[] = []
  const warmStarted: number[] = []
  const state = { announced: 0 }
  const first = makeView(1)
  views.set(1, first)
  const port: AgentTabPort = {
    profile: () => 'default',
    open: (options, profileId) => {
      opened.push({ options, profileId })
      const created = makeView(options.url === 'about:blank' ? 2 : 3)
      views.set(created.id, created)
      return tabInfo(created.id)
    },
    describe: (id) => tabInfo(id),
    announce: () => {
      state.announced += 1
    },
    navigate: (id) => (views.has(id) ? tabInfo(id) : null),
    close: (id) => {
      closed.push(id)
      views.delete(id)
    },
    tabs: () => ({ all: () => [...views.values()], byId: (id) => views.get(id) }),
    network: () => ({
      enabled: () => true,
      warm: async (id) => {
        warmStarted.push(id)
      }
    }),
    markCallerLive: (owner) => {
      live.push(owner)
    },
    isPrivate: () => false,
    ...over
  }
  return {
    tabs: new AgentTabs(port, 20),
    opened,
    closed,
    announced: state.announced,
    live,
    views,
    page: first.page,
    warmStarted
  }
}

test('a private window is refused before anything is counted or created', async () => {
  const h = harness({ isPrivate: () => true })
  await assert.rejects(() => h.tabs.open('https://a.test/'), /private mode/)
  assert.equal(h.opened.length, 0, 'a tab was created in a private window')
  assert.deepEqual(h.live, [], 'the caller was marked live for a tab that was never opened')
})

test('the per-owner quota answers with the number and a way out, and creates nothing', async () => {
  const views = new Map<number, AgentTabView>()
  for (let id = 1; id <= 20; id += 1) views.set(id, makeView(id))
  const h = harness({ tabs: () => ({ all: () => [...views.values()], byId: (id) => views.get(id) }) })
  await assert.rejects(() => h.tabs.open('https://a.test/', 'Agent work', undefined, 'agent:1'), /20 tabs are already open for this task/)
  await assert.rejects(
    () => h.tabs.open('https://a.test/', 'Agent work', undefined, 'agent:1'),
    /Reuse one with navigate_tab/,
    'the refusal stopped naming the way out'
  )
  assert.equal(h.opened.length, 0)
})

test('the global ceiling is a different sentence from the owner quota', async () => {
  const views = new Map<number, AgentTabView>()
  for (let id = 1; id <= TOTAL_AGENT_TAB_LIMIT; id += 1) {
    const view = makeView(id)
    views.set(id, { ...view, owner: `agent:${String(id)}` })
  }
  const h = harness({ tabs: () => ({ all: () => [...views.values()], byId: (id) => views.get(id) }) })
  await assert.rejects(
    () => h.tabs.open('https://a.test/', 'Agent work', undefined, 'agent:new'),
    /24 agent tabs are already open across Aster/
  )
  assert.equal(h.opened.length, 0)
})

test('open hops through about:blank, warms the log, and answers with the record as the renderer sees it', async () => {
  const h = harness()
  const info = await h.tabs.open('https://a.test/page', 'Agent work', 'work-profile', 'agent:7')
  assert.equal(h.opened.length, 1)
  assert.equal(h.opened[0]?.options.url, 'about:blank', 'the first navigation must be the blank hop')
  assert.equal(h.opened[0]?.profileId, 'work-profile', 'an explicit profile must win over the window default')
  assert.deepEqual(h.live, ['agent:7'], 'a new tab makes its caller live immediately')
  assert.deepEqual(h.warmStarted, [2], 'the request log was not started before the page loaded')
  assert.equal(info.id, 2)
})

test('a non-http url is opened directly, without the hop or the log', async () => {
  const h = harness()
  await h.tabs.open('aster://settings')
  assert.equal(h.opened[0]?.options.url, 'aster://settings')
  assert.deepEqual(h.warmStarted, [], 'the log was started for a page that cannot be requested')
})

test('navigate refuses a tab the agent did not open', async () => {
  const h = harness()
  const userView = makeView(9, { agent: false })
  h.views.set(9, userView)
  await assert.rejects(() => h.tabs.navigate(9, 'https://b.test/'), /navigate_tab can only move an Aster agent tab/)
  await assert.rejects(() => h.tabs.navigate(404, 'https://b.test/'), /can only move an Aster agent tab/)
})

test('closing an unknown tab says so, and closing a tab the agent did not open throws', async () => {
  const h = harness()
  assert.deepEqual(await h.tabs.close(404), { closed: false }, 'an unknown id is not an error, it is an answer')
  const userView = makeView(9, { agent: false })
  h.views.set(9, userView)
  await assert.rejects(() => h.tabs.close(9), /may close only tabs that it opened/)
  assert.deepEqual(h.closed, [], 'a refused close still closed something')
  assert.deepEqual(await h.tabs.close(1), { closed: true })
  assert.deepEqual(h.closed, [1])
})
