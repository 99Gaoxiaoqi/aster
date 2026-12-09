/**
 * @kind regression
 *
 * `session.json` has been written in three shapes: a bare url string, an object with ownership, and now
 * an object with pin state and user group membership. Restore must read all three. The dangerous failure
 * is not a crash - it is a file that parses into tabs nobody can see (a group id with no group) or an
 * active index that selects the wrong page, so each repair is asserted on its own.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { EMPTY_SESSION, SESSION_VERSION, parseSession, serializeSession } from '../src/shared/tab-session'

test('the oldest format - bare url strings - still restores as user tabs', () => {
  const session = parseSession({ tabs: ['https://a.test/', 'https://b.test/'], activeIndex: 1 })
  assert.deepEqual(session.tabs, [{ url: 'https://a.test/' }, { url: 'https://b.test/' }])
  assert.deepEqual(session.groups, [])
  assert.equal(session.activeIndex, 1)
})

test('ownership and the agent group label survive the read', () => {
  const session = parseSession({
    tabs: [{ url: 'https://a.test/', agent: true, group: 'Agent work' }],
    activeIndex: 0
  })
  assert.deepEqual(session.tabs, [{ url: 'https://a.test/', agent: true, group: 'Agent work' }])
})

test('owner and openedBy survive the write and the read', () => {
  const written = serializeSession({
    tabs: [{ url: 'https://a.test/', agent: true, owner: 'chat:A', openedBy: 'chat:A' }],
    groups: [],
    activeIndex: 0
  })
  assert.deepEqual(written.tabs[0], {
    url: 'https://a.test/',
    agent: true,
    owner: 'chat:A',
    openedBy: 'chat:A'
  })
  assert.deepEqual(parseSession(written).tabs[0], written.tabs[0])
  assert.deepEqual(parseSession({ tabs: [{ url: 'https://old.test/', agent: true }] }).tabs[0], {
    url: 'https://old.test/',
    agent: true
  })
})

test('pinned flags and group membership survive when the group is in the file', () => {
  const session = parseSession({
    version: 2,
    tabs: [
      { url: 'https://a.test/', pinned: true },
      { url: 'https://b.test/', groupId: 'g1' }
    ],
    groups: [{ id: 'g1', name: 'Work', color: 'rose', collapsed: true }],
    activeIndex: 0
  })
  assert.equal(session.tabs[0]?.pinned, true)
  assert.equal(session.tabs[1]?.groupId, 'g1')
  assert.equal(session.groups.length, 1)
  assert.equal(session.groups[0]?.color, 'rose')
  assert.equal(session.groups[0]?.collapsed, true)
})

test('a groupId with no matching group is cleared, so the tab is still drawn', () => {
  const session = parseSession({
    tabs: [{ url: 'https://a.test/', groupId: 'gone' }],
    groups: [],
    activeIndex: 0
  })
  assert.equal(session.tabs[0]?.groupId, undefined)
  assert.equal(session.tabs.length, 1, 'the tab was dropped along with its group')
})

test('bad groups are repaired or dropped by the same rules the group list uses', () => {
  const session = parseSession({
    tabs: [],
    groups: [
      { id: 'g1', name: '   ', color: 'chartreuse', collapsed: 'yes' },
      { id: 'g1', name: 'duplicate' },
      { name: 'no id' }
    ],
    activeIndex: 0
  })
  assert.deepEqual(session.groups.map((group) => group.id), ['g1'])
  assert.equal(session.groups[0]?.name, '未命名分组')
  assert.equal(session.groups[0]?.color, 'sky')
  assert.equal(session.groups[0]?.collapsed, false)
})

test('url-less and non-object tab entries are skipped instead of becoming blank tabs', () => {
  const session = parseSession({
    tabs: [null, 42, {}, { url: '   ' }, { url: 'https://a.test/' }],
    activeIndex: 0
  })
  assert.deepEqual(session.tabs, [{ url: 'https://a.test/' }])
})

test('activeIndex is clamped into the restored list, including the empty case', () => {
  assert.equal(parseSession({ tabs: ['https://a.test/'], activeIndex: 9 }).activeIndex, 0)
  assert.equal(parseSession({ tabs: ['https://a.test/'], activeIndex: -3 }).activeIndex, 0)
  assert.equal(parseSession({ tabs: [], activeIndex: 4 }).activeIndex, 0)
  assert.equal(parseSession({ tabs: ['https://a.test/', 'https://b.test/'], activeIndex: Number.NaN }).activeIndex, 0)
})

test('a non-object root is an empty session rather than an exception', () => {
  assert.deepEqual(parseSession(null), EMPTY_SESSION)
  assert.deepEqual(parseSession('nope'), EMPTY_SESSION)
  assert.deepEqual(parseSession([]), EMPTY_SESSION)
})

test('the written file names its version and omits absent fields', () => {
  const written = serializeSession({
    tabs: [{ url: 'https://a.test/', pinned: true, agent: false }, { url: 'https://b.test/' }],
    groups: [{ id: 'g1', name: 'Work', color: 'sky', collapsed: false }],
    activeIndex: 1
  })
  assert.equal(written.version, SESSION_VERSION)
  assert.deepEqual(written.tabs, [{ url: 'https://a.test/', pinned: true }, { url: 'https://b.test/' }])
  assert.equal('agent' in written.tabs[0]!, false, 'agent:false was written as if the tab were agent-owned history')
  assert.deepEqual(parseSession(written), {
    tabs: written.tabs,
    groups: written.groups,
    activeIndex: 1
  })
})
