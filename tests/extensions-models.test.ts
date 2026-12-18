/**
 * @kind regression
 *
 * The data behind the five shimmed Chrome APIs, checked as data: the bookmark tree Chrome expects,
 * history folded per page instead of per visit, a session id that still names its tab after the next
 * close, and the change events a sync extension listens to.
 *
 * These are pure functions over the app's own stores, which is also the point: the answer an extension
 * gets is the same one the settings page and the history page read, not a second copy of the truth.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { Bookmark } from '../src/main/bookmark-store'
import type { Visit } from '../src/main/history-store'
import {
  bookmarkEvents,
  bookmarkId,
  chromeChildren,
  chromeNode,
  chromeTree,
  createBookmarkInput,
  recentBookmarks,
  searchBookmarks,
  urlOfId
} from '../src/main/extensions/bookmarks'
import { historyId, historyItems, searchHistory, topSites, urlOfHistoryId, visitItems } from '../src/main/extensions/history'
import { extensionInfo, managementEvents } from '../src/main/extensions/management'
import { closedTabOf, recentlyClosed, sessionIdFor } from '../src/main/extensions/sessions'
import { METHOD_PERMISSION, PERMISSION_TEXT } from '../src/shared/extensions'

const bookmark = (url: string, title: string, addedAt: number): Bookmark => ({ url, title, addedAt })

const visits: Visit[] = [
  { id: 'v1', title: 'Example', url: 'https://example.com/', visitedAt: 1_000, owner: 'user' },
  { id: 'v2', title: 'Example', url: 'https://example.com/', visitedAt: 2_000, owner: 'user' },
  { id: 'v3', title: 'Docs', url: 'https://docs.test/a', visitedAt: 3_000, owner: 'agent' },
  { id: 'v4', title: 'Old', url: 'https://old.test/', visitedAt: 4, owner: 'user' }
]

test('the tree has Chrome’s four folders, and every link decodes back to its url', () => {
  const rows = [bookmark('https://a.test/', 'A', 20), bookmark('https://b.test/', 'B', 10)]
  const tree = chromeTree(rows)
  assert.equal(tree.id, '0')
  assert.deepEqual(tree.children?.map((node) => node.id), ['1', '2', '3'])
  const other = tree.children?.[1]
  assert.deepEqual(other?.children?.map((node) => node.title), ['A', 'B'])
  const id = other?.children?.[0]?.id ?? ''
  assert.equal(urlOfId(id), 'https://a.test/')
  assert.equal(bookmarkId('https://a.test/'), id)
  assert.equal(chromeNode(rows, id)?.url, 'https://a.test/')
  assert.equal(chromeNode(rows, bookmarkId('https://gone.test/')), undefined)
})

test('getChildren answers for the three root folders and refuses an id that is not one', () => {
  const rows = [bookmark('https://a.test/', 'A', 1)]
  assert.deepEqual(chromeChildren(rows, '0')?.map((node) => node.id), ['1', '2', '3'])
  assert.deepEqual(chromeChildren(rows, '2')?.map((node) => node.url), ['https://a.test/'])
  assert.deepEqual(chromeChildren(rows, '1'), [])
  assert.equal(chromeChildren(rows, 'not-an-id'), undefined)
})

test('search needs every word, and an empty query finds nothing', () => {
  const rows = [
    bookmark('https://news.example/politics', 'Morning politics', 1),
    bookmark('https://docs.test/a', 'API reference', 2)
  ]
  assert.deepEqual(searchBookmarks(rows, 'polit').map((node) => node.url), ['https://news.example/politics'])
  assert.deepEqual(searchBookmarks(rows, 'api reference').map((node) => node.url), ['https://docs.test/a'])
  assert.deepEqual(searchBookmarks(rows, 'api missing'), [])
  assert.deepEqual(searchBookmarks(rows, ''), [])
  assert.deepEqual(searchBookmarks(rows, { url: 'https://docs.test/a' }).map((node) => node.title), ['API reference'])
  // Chrome compares addresses in canonical form: a bare host equals its trailing-slash form.
  const rootRows = [bookmark('https://site.test/', 'Site', 3)]
  assert.deepEqual(searchBookmarks(rootRows, { url: 'https://site.test' }).map((node) => node.url), ['https://site.test/'])
})

test('getRecent is by when it was saved, not by list position', () => {
  const rows = [
    bookmark('https://old.test/', 'Old', 10),
    bookmark('https://new.test/', 'New', 30),
    bookmark('https://mid.test/', 'Mid', 20)
  ]
  assert.deepEqual(recentBookmarks(rows, 2).map((node) => node.url), ['https://new.test/', 'https://mid.test/'])
  assert.deepEqual(recentBookmarks(rows, 0), [])
})

test('creating a bookmark needs a url and the one folder links live in; folders are refused', () => {
  assert.deepEqual(createBookmarkInput({ url: 'https://a.test/', title: 'A' }), {
    url: 'https://a.test/',
    title: 'A'
  })
  assert.ok('problem' in createBookmarkInput({ title: 'no url' }))
  assert.ok('problem' in createBookmarkInput({ url: 'not a url' }))
  assert.ok('problem' in createBookmarkInput({ url: 'https://a.test/', parentId: '1' }))
})

test('bookmark events are the difference: created, renamed, removed', () => {
  const before = [bookmark('https://keep.test/', 'Keep', 1), bookmark('https://gone.test/', 'Gone', 2)]
  const after = [bookmark('https://keep.test/', 'Kept', 1), bookmark('https://new.test/', 'New', 3)]
  const events = bookmarkEvents(before, after)
  const names = events.map((event) => event.name).sort()
  assert.deepEqual(names, ['bookmarks.onChanged', 'bookmarks.onCreated', 'bookmarks.onRemoved'])
  const removed = events.find((event) => event.name === 'bookmarks.onRemoved')
  assert.equal(removed?.args[0], bookmarkId('https://gone.test/'))
  const changed = events.find((event) => event.name === 'bookmarks.onChanged')
  assert.deepEqual(changed?.args[1], { title: 'Kept' })
})

test('history is folded per page: one item, the latest title, the number of visits', () => {
  const items = historyItems(visits)
  assert.equal(items.length, 3)
  const example = items.find((item) => item.url === 'https://example.com/')
  assert.equal(example?.visitCount, 2)
  assert.equal(example?.lastVisitTime, 2_000)
  assert.equal(urlOfHistoryId(example?.id ?? ''), 'https://example.com/')
  assert.equal(historyId('https://example.com/'), example?.id)
})

test('search defaults to the last day, as Chrome’s does, and maxResults 0 means all', () => {
  const base = 1_000_000_000_000
  const day = 24 * 60 * 60 * 1000
  const recent: Visit[] = [
    { id: 'a', title: 'Example', url: 'https://example.com/', visitedAt: base },
    { id: 'b', title: 'Example', url: 'https://example.com/', visitedAt: base + 1_000 },
    { id: 'c', title: 'Docs', url: 'https://docs.test/a', visitedAt: base + 2_000 },
    { id: 'd', title: 'Old', url: 'https://old.test/', visitedAt: base - 2 * day }
  ]
  const now = base + 3_000
  // The default window is one day, so a visit from three days ago is not in it.
  assert.deepEqual(searchHistory(recent, {}, now).map((item) => item.url), [
    'https://docs.test/a',
    'https://example.com/'
  ])
  assert.equal(searchHistory(recent, { maxResults: 0, startTime: 0 }, now).length, 3)
  assert.deepEqual(searchHistory(recent, { text: 'docs' }, now).map((item) => item.url), ['https://docs.test/a'])
  assert.deepEqual(searchHistory(recent, { endTime: base + 1_500, startTime: 0 }, now).length, 2)
})

test('getVisits lists the page’s visits newest first, and topSites ranks by visits', () => {
  const page = visitItems(visits, 'https://example.com/')
  assert.deepEqual(page.map((visit) => visit.visitTime), [2_000, 1_000])
  assert.deepEqual(topSites(visits).map((site) => site.url), [
    'https://example.com/',
    'https://docs.test/a',
    'https://old.test/'
  ])
})

test('a session id survives the next close, and a closed tab hides its url from an extension that may not see it', () => {
  const closed = [
    { url: 'https://a.test/', title: 'A', closedAt: 1_000 },
    { url: 'https://b.test/', title: 'B', closedAt: 2_000 }
  ]
  const id = sessionIdFor(closed[0]!)
  const restored = closedTabOf(id)
  // The id carries the page, not its title: a restored tab's title comes from the page it loads.
  assert.equal(restored?.url, closed[0]!.url)
  assert.equal(restored?.closedAt, closed[0]!.closedAt)
  assert.equal(closedTabOf('nonsense'), null)

  const visible = recentlyClosed(closed, { maxResults: 5, showsUrl: () => true })
  assert.deepEqual(visible.map((entry) => (entry.tab as { url?: string }).url), ['https://b.test/', 'https://a.test/'])
  const hidden = recentlyClosed(closed, { maxResults: 5, showsUrl: () => false })
  assert.equal((hidden[0]?.tab as { url?: string }).url, undefined)
  assert.equal(recentlyClosed(closed, { maxResults: 0, showsUrl: () => true }).length, 0)
})

test('management sees the same rows as settings, and reports only real changes', () => {
  const row = {
    id: 'a'.repeat(32),
    name: 'Tool',
    version: '1.0.0',
    description: 'Does things',
    enabled: true,
    pinned: false,
    hasOptions: false,
    fromStore: true,
    manifest: {
      manifest_version: 3,
      version: '1.0.0',
      permissions: ['bookmarks', 'https://*/*'],
      host_permissions: ['https://example.com/*'],
      icons: { '16': 'icon16.png', '48': 'icon48.png' }
    }
  }
  const info = extensionInfo(row as Parameters<typeof extensionInfo>[0])
  assert.deepEqual(info.permissions, ['bookmarks'])
  assert.deepEqual(info.hostPermissions, ['https://example.com/*', 'https://*/*'])
  assert.deepEqual(info.icons, [
    { size: 16, url: `crx://extension-icon/${row.id}/16/1` },
    { size: 48, url: `crx://extension-icon/${row.id}/48/1` }
  ])
  assert.equal(info.installType, 'normal')

  const off = { ...row, enabled: false }
  const events = managementEvents([row as Parameters<typeof extensionInfo>[0]], [off as Parameters<typeof extensionInfo>[0]])
  assert.deepEqual(events.map((event) => event.name), ['management.onDisabled'])
  assert.deepEqual(
    managementEvents([], [row as Parameters<typeof extensionInfo>[0]]).map((event) => event.name),
    ['management.onInstalled']
  )
  assert.deepEqual(
    managementEvents([row as Parameters<typeof extensionInfo>[0]], []).map((event) => event.args[0]),
    [row.id]
  )
})

test('every shim method family names the permission it needs, and every warnable permission has words', () => {
  assert.deepEqual(Object.keys(METHOD_PERMISSION).sort(), [
    'bookmarks.',
    'debugger.',
    'dnr.',
    'downloads.',
    'history.',
    'identity.',
    'management.',
    'offscreen.',
    'proxy.',
    'sessions.',
    'sidePanel.',
    'tabGroups.',
    'tabs.',
    'topSites.',
    'webRequest.'
  ])
  assert.deepEqual(METHOD_PERMISSION['dnr.'], ['declarativeNetRequest', 'declarativeNetRequestWithHostAccess'])
  for (const key of ['bookmarks', 'history', 'topSites', 'sessions', 'management']) {
    assert.equal(PERMISSION_TEXT[key], `extension.permission.${key}`)
  }
})
