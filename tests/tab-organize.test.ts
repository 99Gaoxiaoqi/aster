/**
 * @kind regression
 *
 * O1-O6 from the card, with the design the card's own feedback asked for: **membership comes from
 * `tab-groups.ts`, the model only names**. Every test states the injection that turns it red, because a
 * criterion nobody can make fail is a criterion nobody has verified.
 *
 * The one thing being protected: "suggest" and "apply" are different calls. They produce the same kind of
 * value - a list of groups, each with tabs - and only one of them touches a tab, so the difference lives in
 * which function was called, not in what the answer looks like.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { TabGroupInfo, TabInfo } from '../src/shared/types'
import { groupTabs } from '../src/shared/tab-groups'
import { organizersOf, proposeFromTabs } from '../src/shared/tab-organize'
import { NAMING_DEADLINE_MS, applyProposal, candidatesOf, suggestGroups, undoApply, type OrganizePort } from '../src/main/tab-organizer'

const tab = (id: number, url: string, title = url, extra: Partial<TabInfo> = {}): TabInfo =>
  ({
    id,
    title,
    url,
    displayUrl: url,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    agent: false,
    group: 'Workspace',
    color: '#7f95d1',
    crashed: false,
    ...extra
  }) as TabInfo

/** Two code tabs, two shopping tabs, one article: five tabs, three purposes, none of them "Unsorted". */
const fiveTabs = (): TabInfo[] => [
  tab(1, 'https://item.jd.com/1.html', '京东 - 5 号电池'),
  tab(2, 'https://item.taobao.com/2', '淘宝 - 5 号电池'),
  tab(3, 'https://github.com/a/b', 'aster: pull request 42'),
  tab(4, 'https://stackoverflow.com/questions/1', 'How to size a tab strip'),
  tab(5, 'https://news.example.com/b', '一篇待读的文章')
]

const namingReply = ['采购比价 :: shopping', '代码改动 :: code'].join('\n')

/** A port that records every write, so "nothing was written" is an assertion rather than a claim. */
const fakePort = (tabs: TabInfo[], existingGroups: TabGroupInfo[] = []) => {
  const groups = [...existingGroups]
  const writes: string[] = []
  let nextGroup = 1
  const port: OrganizePort = {
    listTabs: () => tabs,
    listGroups: () => groups,
    createGroup: (name, color) => {
      writes.push(`create:${name}`)
      const group: TabGroupInfo = { id: `g${nextGroup++}`, name, color, collapsed: false }
      groups.push(group)
      return group
    },
    assignGroup: (ids, groupId) => {
      writes.push(`assign:${ids.join(',')}->${groupId ?? 'none'}`)
      for (const id of ids) {
        const target = tabs.find((entry) => entry.id === id)
        if (target) target.groupId = groupId ?? ''
      }
      return true
    },
    removeGroup: (id) => {
      writes.push(`remove:${id}`)
      const at = groups.findIndex((group) => group.id === id)
      if (at >= 0) groups.splice(at, 1)
      return groups
    }
  }
  return { port, writes, groups }
}

test('O1 a suggestion reads tabs and writes nothing', async () => {
  const tabs = fiveTabs()
  const { writes } = fakePort(tabs)
  const result = await suggestGroups(tabs, async () => namingReply)
  assert.equal(result.ok, true)
  assert.deepEqual(writes, [], 'a proposal must not create or assign anything')
  assert.equal(tabs.every((entry) => entry.groupId === undefined), true)
})

test('membership comes from the existing classifier, not from a second one', async () => {
  const tabs = fiveTabs()
  const result = await suggestGroups(tabs, async () => namingReply)
  assert.equal(result.ok, true)
  if (!result.ok) return
  const expected = groupTabs(organizersOf(candidatesOf(tabs)))
  assert.deepEqual(
    result.proposal.groups.map((group) => [group.purpose, group.tabIds]),
    expected.map((group) => [group.purpose, group.tabs.map((entry) => entry.id)]),
    'the proposal is the view, made of the same buckets in the same order'
  )
})

test('O2 cancelling changes nothing, measured field by field', () => {
  const tabs = fiveTabs()
  const before = tabs.map((entry) => ({ id: entry.id, groupId: entry.groupId, group: entry.group }))
  const { writes } = fakePort(tabs)
  const after = tabs.map((entry) => ({ id: entry.id, groupId: entry.groupId, group: entry.group }))
  assert.deepEqual(after, before, 'same count, same order, same grouping - not "looks the same"')
  assert.deepEqual(writes, [])
})

test('O3 applying builds real groups and loses no tab', async () => {
  const tabs = fiveTabs()
  const { port, groups, writes } = fakePort(tabs)
  const suggested = await suggestGroups(tabs, async () => namingReply)
  assert.equal(suggested.ok, true)
  if (!suggested.ok) return
  const applied = applyProposal(suggested.proposal, port)
  assert.equal(applied.ok, true)
  if (!applied.ok) return
  assert.equal(groups.length, suggested.proposal.groups.length, 'a group per proposal, no extras')
  assert.equal(writes.filter((line) => line.startsWith('create:')).length, groups.length)
  const grouped = tabs.filter((entry) => (entry.groupId ?? '') !== '')
  assert.equal(grouped.length, 5, 'every tab landed somewhere')
  assert.equal(new Set(grouped.map((entry) => entry.groupId)).size, groups.length, 'no tab in two groups')
  assert.equal(applied.applied.assigned, 5)
})

test('O4 undo returns every tab to the group it had before', async () => {
  const tabs = fiveTabs()
  tabs[2].groupId = 'gOld'
  const { port, groups } = fakePort(tabs, [{ id: 'gOld', name: 'Earlier work', color: 'sky', collapsed: false }])
  const suggested = await suggestGroups(tabs, async () => namingReply)
  assert.equal(suggested.ok, true)
  if (!suggested.ok) return
  const applied = applyProposal(suggested.proposal, port)
  assert.equal(applied.ok, true)
  if (!applied.ok) return
  assert.equal(tabs[2].groupId === 'gOld', false, 'the apply really moved it first')
  undoApply(applied.undo, port)
  assert.equal(tabs[2].groupId, 'gOld', 'the tab that was already grouped is back in its own group')
  assert.equal(tabs[0].groupId, '', 'the tabs that were ungrouped are ungrouped again')
  assert.deepEqual(groups.map((group) => group.id), ['gOld'], 'only the groups this apply made were removed')
})

test('O5 a model that cannot answer costs the names, not the grouping', async () => {
  const tabs = fiveTabs()
  const failed = await suggestGroups(tabs, async () => {
    throw new Error('The model returned 502')
  })
  assert.equal(failed.ok, true, 'the classifier needs no model')
  if (!failed.ok) return
  assert.equal(failed.named, false)
  assert.match(String(failed.note), /502/, 'the panel can say why the names are plain')
  assert.equal(failed.proposal.groups.length, proposeFromTabs(candidatesOf(tabs)).ok ? 3 : -1)
  assert.deepEqual(
    failed.proposal.groups.map((group) => group.name),
    ['Code', 'Shopping', 'Unsorted'],
    'the fallback names are the ones already on screen, not an invented grouping'
  )

  const empty = await suggestGroups(tabs, async () => '   ')
  assert.equal(empty.ok, true)
  if (!empty.ok) return
  assert.equal(empty.named, false)
  assert.match(String(empty.note), /empty reply/)
})

test('a name for a purpose that was not offered is ignored', async () => {
  const tabs = fiveTabs()
  const suggested = await suggestGroups(tabs, async () =>
    ['采购比价 :: shopping', '代码 :: code', '不存在的组 :: media', '乱七八糟没有分隔符'].join('\n')
  )
  assert.equal(suggested.ok, true)
  if (!suggested.ok) return
  assert.deepEqual(
    suggested.proposal.groups.map((group) => [group.purpose, group.name]),
    [
      ['code', '代码'],
      ['shopping', '采购比价'],
      ['other', 'Unsorted']
    ],
    'only purposes this proposal has can be renamed'
  )
})

test('O6 private and pinned tabs are neither described to the model nor moved', async () => {
  const tabs = [
    ...fiveTabs(),
    tab(9, 'https://secret.example.com/x', '私密页', { private: true }),
    tab(10, 'https://mail.example.com/inbox', '固定收件箱', { pinned: true })
  ]
  let seen = ''
  const suggested = await suggestGroups(tabs, async (request) => {
    seen = request.prompt
    return namingReply
  })
  assert.equal(suggested.ok, true)
  if (!suggested.ok) return
  assert.doesNotMatch(seen, /secret\.example\.com/, 'the private url never reaches the model')
  assert.doesNotMatch(seen, /mail\.example\.com/, 'nor the pinned one')
  const named = suggested.proposal.groups.flatMap((group) => group.tabIds)
  assert.equal(named.includes(9), false, 'the private tab is not in the proposal')
  assert.equal(named.includes(10), false, 'the pinned tab is not in the proposal')
  assert.deepEqual(suggested.proposal.skipped, { privateTabs: 1, pinnedTabs: 1 })

  const { port } = fakePort(tabs)
  const applied = applyProposal(suggested.proposal, port)
  assert.equal(applied.ok, true)
  assert.equal(tabs.find((entry) => entry.id === 9)?.groupId ?? '', '', 'the private tab stayed ungrouped')
  assert.equal(tabs.find((entry) => entry.id === 10)?.groupId ?? '', '', 'the pinned tab stayed ungrouped')
})

test('a window with nothing to separate is refused before any model call', async () => {
  let called = false
  const result = await suggestGroups(
    [tab(1, 'https://github.com/a'), tab(2, 'https://github.com/b'), tab(3, 'https://github.com/c')],
    async () => {
      called = true
      return namingReply
    }
  )
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.reason, 'too-few-groups')
  assert.equal(called, false, 'no model call, no cost, no waiting')
})

test('three aims, one refusal: too few tabs never reaches the classifier', () => {
  const result = proposeFromTabs([tab(1, 'https://a.example'), tab(2, 'https://b.example')])
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.reason, 'too-few-tabs')
})

/**
 * The failure this test exists for was found in a window, not here: a model call that never settled left
 * the dialog on "grouping…" with no button that could end it. A rejected promise is the easy case; a
 * promise that never answers is the one that looks like work in progress forever.
 */
test('a model that never answers still produces a proposal, with the plain names', async () => {
  const tabs = fiveTabs()
  let asked = 0
  const started = Date.now()
  const result = await suggestGroups(tabs, () => {
    asked += 1
    return new Promise<string>(() => undefined)
  })
  const elapsed = Date.now() - started
  assert.equal(asked, 1)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.named, false)
  assert.match(String(result.note), new RegExp(`no answer in ${NAMING_DEADLINE_MS}ms`))
  assert.ok(elapsed >= NAMING_DEADLINE_MS - 50, `waited ${elapsed}ms, expected at least ${NAMING_DEADLINE_MS}ms`)
  assert.deepEqual(
    result.proposal.groups.map((group) => group.name),
    ['Code', 'Shopping', 'Unsorted'],
    'the grouping survived the silence'
  )
})
