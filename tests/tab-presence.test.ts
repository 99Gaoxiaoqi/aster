/**
 * The presence and rest policy, tested without Electron.
 *
 * These seven methods were moved out of `browser-manager.ts` in #178. They used to be reachable only
 * through a real manager, which means the interesting answers - which state an event lands on, which
 * tab a sweep picks, what a "stop" does to the dialog - could only be read from a running window.
 *
 * The store is the real `TabStore`; only the page is a stub, because the questions here are about the
 * decision, not about Chromium.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { TabStore } from '../src/main/tab-store.js'
import type { TabRecord } from '../src/main/tab-record.js'
import { TabPresence, type TabPresencePorts } from '../src/main/tab-presence.js'
import type { BehaviourSettings } from '../src/shared/types.js'

interface FakePage {
  url: string
  holding: boolean
  destroyed: boolean
  audible: boolean
  captured: boolean
  loads: string[]
  probes: number
}

const page = (url: string): FakePage => ({
  url,
  holding: false,
  destroyed: false,
  audible: false,
  captured: false,
  loads: [],
  probes: 0
})

const record = (id: number, url: string, lastActiveAt: number, overrides: Partial<FakePage> = {}): TabRecord => {
  const p = { ...page(url), ...overrides }
  return {
    id,
    view: {
      webContents: {
        id: id + 100,
        isDestroyed: () => p.destroyed,
        getURL: () => p.url,
        loadURL: (target: string) => {
          p.loads.push(target)
          p.url = target
          return Promise.resolve()
        },
        isCurrentlyAudible: () => p.audible,
        isBeingCaptured: () => p.captured,
        executeJavaScript: () => {
          p.probes += 1
          return Promise.resolve(p.holding)
        }
      }
    },
    title: `tab ${String(id)}`,
    url,
    displayUrl: url,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    agent: false,
    agentOwned: false,
    owner: 'user',
    group: '',
    color: '',
    crashed: false,
    muted: false,
    private: false,
    profileId: null,
    pinned: false,
    groupId: '',
    shellPage: null,
    suspendedUrl: null,
    lastActiveAt
  } as unknown as TabRecord
}

const make = (cleanAfterMinutes = 30): {
  store: TabStore
  presence: TabPresence
  events: string[]
  closed: number[]
  behaviour: { cleanAfterMinutes: number }
  setSplit: (id: number | null) => void
} => {
  const store = new TabStore()
  const events: string[] = []
  const closed: number[] = []
  const behaviour = { cleanAfterMinutes }
  let split: number | null = null
  const ports: TabPresencePorts = {
    store,
    behaviourSource: () => behaviour as unknown as BehaviourSettings,
    closeTab: (tabId) => closed.push(tabId),
    emitPresence: () => events.push('presence'),
    refreshAgentOverlay: () => events.push('overlay'),
    publish: () => events.push('publish'),
    splitId: () => split
  }
  return { store, presence: new TabPresence(ports), events, closed, behaviour, setSplit: (id) => (split = id) }
}

test('each real presence move lands in the store and is published once', () => {
  const { store, presence, events } = make()
  store.set(1, record(1, 'https://one.test/', 0))

  const moves = [
    ['task:start', 'running'],
    ['input:request', 'awaiting-input'],
    ['input:answer', 'running'],
    ['task:finish', 'done'],
    ['user:seen', 'idle']
  ] as const
  for (const [event, expected] of moves) {
    assert.deepEqual(presence.applyPresence(1, event), { ok: true }, `${event} must be accepted`)
    assert.equal(store.presenceOf(1), expected, `${event} must land on ${expected}`)
  }
  assert.deepEqual(events, Array(5).fill(['presence', 'overlay']).flat(), 'every move publishes presence and the overlay')

  const before = events.length
  assert.deepEqual(presence.applyPresence(1, 'user:seen'), { ok: false, reason: 'nothing-unread' })
  assert.equal(events.length, before, 'a refused move must not publish anything')
})

test('a stop settles work in progress and leaves a finished or failed tab alone', () => {
  const { store, presence } = make()
  for (const [id, state] of [[1, 'running'], [2, 'awaiting-input'], [3, 'done'], [4, 'error']] as const) {
    store.set(id, record(id, `https://${String(id)}.test/`, 0))
    store.setPresence(id, state)
  }
  assert.equal(presence.settlePresenceAfterStop(), 2)
  assert.equal(store.presenceOf(1), 'stopped')
  assert.equal(store.presenceOf(2), 'stopped')
  assert.equal(store.presenceOf(3), 'done', 'an unread result must not be erased by a stop')
  assert.equal(store.presenceOf(4), 'error', 'a failed tab must stay readable')
})

test('the sweep takes the oldest eligible tab, not the active, pinned or still-recent ones', () => {
  const { store, presence, events } = make(30)
  const now = 10_000_000
  // id 1 is the most recent (rank 0); id 12 is the oldest (rank 11). The policy keeps the top 10 by rank.
  for (let id = 1; id <= 12; id += 1) store.set(id, record(id, `https://e${String(id)}.test/`, now - id * 600_000))
  store.setActive(1)
  const pinned = store.get(11)
  assert.ok(pinned)
  pinned.pinned = true

  assert.deepEqual(presence.suspendIdleTabs(now), [12])
  const oldest = store.get(12)
  assert.ok(oldest)
  assert.equal(oldest.suspendedUrl, 'https://e12.test/')
  assert.deepEqual(oldest.view.webContents.getURL(), 'about:blank', 'a suspended page is blanked, not closed')
  assert.equal(store.get(11)?.suspendedUrl, null, 'a pinned tab is never suspended')
  assert.equal(store.get(1)?.suspendedUrl, null, 'the active tab is never suspended')
  assert.deepEqual(events, ['publish'])
})

test('a suspended tab keeps the url the unchanged wake path reloads', () => {
  const { store, presence } = make(30)
  const now = 10_000_000
  for (let id = 1; id <= 11; id += 1) store.set(id, record(id, `https://w${String(id)}.test/`, now))
  store.set(12, record(12, 'https://wake-me.test/page', now - 60 * 60_000))

  assert.deepEqual(presence.suspendIdleTabs(now), [12])
  const asleep = store.get(12)
  assert.ok(asleep)
  assert.equal(asleep.suspendedUrl, 'https://wake-me.test/page', 'the wake path has nothing else to reload')
})

test('the sweep does nothing when the setting is off', () => {
  const { store, presence, events } = make(0)
  const now = 10_000_000
  for (let id = 1; id <= 12; id += 1) store.set(id, record(id, `https://off${String(id)}.test/`, now - 24 * 60 * 60_000))
  assert.deepEqual(presence.suspendIdleTabs(now), [])
  assert.deepEqual(events, [])
})

test('a page holding unsent input is skipped, and the next eligible tab takes the slot', async () => {
  const { store, presence } = make(30)
  const now = 10_000_000
  for (let id = 1; id <= 12; id += 1) store.set(id, record(id, `https://i${String(id)}.test/`, now - id * 600_000))
  const oldest = record(12, 'https://i12.test/', now - 12 * 600_000, { holding: true })
  store.set(12, oldest)

  await presence.refreshInputHolding()
  assert.deepEqual(presence.suspendIdleTabs(now), [11])
  assert.equal(oldest.suspendedUrl, null, 'a page with unsent input must not be put to sleep')
})

test('wait keeps the dialog, and stop closes the tab the dialog is about', () => {
  const { store, presence, closed } = make()
  store.set(1, record(1, 'https://hung.test/', 0))
  store.hangEvent({ type: 'unresponsive', tabId: 1, at: 5_000 })

  assert.deepEqual(presence.hangAction('wait'), { stopped: false, reason: 'waiting' })
  assert.equal(store.hangState.phase, 'waiting')

  assert.deepEqual(presence.hangAction('stop'), { stopped: true, tabId: 1 })
  assert.deepEqual(closed, [1], 'stop has to end the page, not just the dialog')
})
