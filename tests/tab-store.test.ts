/**
 * The four invariants, each with its own write point.
 *
 * Before #176 these rules were maintained where they were needed: `activeId` was assigned in `activate`
 * and again when the active tab closed, `presence` was deleted beside the tab delete in one method and
 * re-set in another, and the hang state was reset in a third. A test could not say "this rule holds";
 * it could only say "this call site does what it did last week".
 *
 * These cases are about the store alone - no Electron, no window, no manager.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { TabStore } from '../src/main/tab-store.js'
import type { TabRecord } from '../src/main/tab-record.js'

const record = (id: number): TabRecord =>
  ({ id, view: { webContents: { id: id + 100, isDestroyed: () => false } } }) as unknown as TabRecord

const make = (): { store: TabStore; events: string[] } => {
  const events: string[] = []
  const store = new TabStore({
    presenceChanged: () => events.push('presence'),
    hangChanged: () => events.push('hang')
  })
  return { store, events }
}

test('a record stored under another id is refused, not silently re-keyed', () => {
  const { store } = make()
  assert.throws(() => store.set(1, record(2)), /does not match record\.id/)
  store.set(1, record(1))
  assert.equal(store.size, 1)
})

test('setActive refuses an id that is not a tab, and accepts null', () => {
  const { store } = make()
  store.set(1, record(1))
  assert.throws(() => store.setActive(9), /no tab 9/)
  store.setActive(1)
  assert.equal(store.activeId, 1)
  store.setActive(null)
  assert.equal(store.activeId, null)
})

test('setPresence refuses an id that is not a tab, and reports whether it changed', () => {
  const { store } = make()
  store.set(1, record(1))
  assert.throws(() => store.setPresence(9, 'idle'), /no tab 9/)
  assert.equal(store.setPresence(1, 'running'), true)
  assert.equal(store.setPresence(1, 'running'), false, 'the same state is not a change')
  assert.equal(store.presenceOf(1), 'running')
})

test('groups are replaced whole: the list the caller passed cannot change them later', () => {
  const { store } = make()
  const list = [{ id: 'g1', name: 'one', color: '#123456', collapsed: false }]
  store.replaceGroups(list)
  list.push({ id: 'g2', name: 'two', color: '#123456', collapsed: false })
  assert.equal(store.groups.length, 1, 'the store kept a reference to the caller\'s array')
  assert.equal(store.groups[0]?.id, 'g1')
})

test('deleting a tab takes its presence, its active id and its hang state with it', () => {
  const { store, events } = make()
  store.set(1, record(1))
  store.setActive(1)
  store.setPresence(1, 'running')
  store.hangEvent({ type: 'unresponsive', tabId: 1, at: Date.now() })
  assert.equal(store.hangState.tabId, 1)

  events.length = 0
  assert.equal(store.delete(1), true)
  assert.equal(store.activeId, null, 'activeId still points at a tab that is gone')
  assert.equal(store.presenceOf(1), undefined, 'a presence record outlived its tab')
  assert.equal(store.hangState.tabId, null, 'the hang dialog is about a tab that is gone')
  assert.deepEqual(events.sort(), ['hang', 'presence'], 'the store has to say what it changed')
})

test('deleting an unknown id changes nothing and says nothing', () => {
  const { store, events } = make()
  assert.equal(store.delete(7), false)
  assert.deepEqual(events, [])
})

test('two hangs in a row leave one live timer, not two', () => {
  const { store } = make()
  const live = new Set<unknown>()
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  try {
    globalThis.setTimeout = ((handler: () => void, ms?: number) => {
      const token = { handler, ms, unref: () => undefined }
      live.add(token)
      return token
    }) as unknown as typeof setTimeout
    globalThis.clearTimeout = ((token: unknown) => {
      live.delete(token)
    }) as unknown as typeof clearTimeout

    store.set(1, record(1))
    store.set(2, record(2))
    store.hangEvent({ type: 'unresponsive', tabId: 1, at: Date.now() })
    store.hangEvent({ type: 'unresponsive', tabId: 2, at: Date.now() })
    assert.equal(live.size, 1, 'a second hanging tab left the first timer running')
    // The user answers: no timer may survive the answer.
    store.waitHang()
    assert.equal(live.size, 0, 'the timer outlived the answer')
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
  }
})

test('clear empties the tabs and every state about them', () => {
  const { store } = make()
  store.set(1, record(1))
  store.setActive(1)
  store.setPresence(1, 'running')
  store.clear()
  assert.equal(store.size, 0)
  assert.equal(store.activeId, null)
  assert.equal(store.presenceOf(1), undefined)
})

test('reordering keeps the presence, the active tab and the hang state', () => {
  // `applyUserOrder` used to rebuild the map with clear + set. Through the store's overrides that looks
  // exactly like "every tab closed": presence dropped, activeId lost, hang reset. A reorder is not a close.
  const { store, events } = make()
  store.set(1, record(1))
  store.set(2, record(2))
  store.setActive(2)
  store.setPresence(2, 'running')
  store.hangEvent({ type: 'unresponsive', tabId: 2, at: Date.now() })
  events.length = 0

  store.reorder([2, 1])
  assert.deepEqual([...store.keys()], [2, 1], 'the new order was not applied')
  assert.equal(store.activeId, 2)
  assert.equal(store.presenceOf(2), 'running')
  assert.equal(store.hangState.tabId, 2)
  assert.deepEqual(events, [], 'a reorder must not announce that anything was removed')
})
