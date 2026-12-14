/**
 * @kind regression
 *
 * The pure layer under the shims, frozen: the functions that turn the app's own stores into the shapes
 * Chrome hands an extension. The six refactor knives move the family methods; those methods mostly "read
 * a store, call one of these, return its answer", so this layer is where a move breaks silently.
 *
 * Scope, stated because it must not be overread: **this is the pure-function layer**. The `invoke` /
 * assembly layer has no runtime baseline — `src/main/extensions/shims.ts` imports `electron` at module
 * top, so it cannot be imported by this harness, and nothing else here calls it.
 *
 * Each case is compared on its own, so a difference names the case that changed rather than printing two
 * large JSON documents.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  bookmarkId,
  chromeChildren,
  chromeNode,
  chromeTree,
  recentBookmarks,
  urlOfId
} from '../src/main/extensions/bookmarks'
import {
  historyId,
  historyItems,
  searchHistory,
  topSites,
  urlOfHistoryId,
  visitItems
} from '../src/main/extensions/history'
import { closedTabOf, recentlyClosed, sessionIdFor } from '../src/main/extensions/sessions'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
const SNAPSHOT = path.join(ROOT, 'tests', 'fixtures', 'shims-pure-baseline.json')
const WRITE = process.env.SHIMS_BASELINE === 'write'
const UNDEFINED = '__undefined__'

const bookmarks = [
  { url: 'https://a.test/', title: 'A', addedAt: 20 },
  { url: 'https://b.test/', title: 'B', addedAt: 10 },
  { url: 'https://c.test/', title: 'C', addedAt: 30 }
]
const visits = [
  { id: 'v1', title: 'Example', url: 'https://example.com/', visitedAt: 1_000, owner: 'user' as const },
  { id: 'v2', title: 'Example', url: 'https://example.com/', visitedAt: 2_000, owner: 'user' as const },
  { id: 'v3', title: 'Docs', url: 'https://docs.test/a', visitedAt: 3_000, owner: 'agent' as const }
]
const closed = [{ url: 'https://closed.test/', title: 'Closed', closedAt: 5_000 }]
const tabId = sessionIdFor(closed[0])

/** Every case: a name, and the answer. Names are what a failing assertion prints. */
const CASES: Record<string, () => unknown> = {
  'bookmarks.chromeTree': () => chromeTree(bookmarks),
  'bookmarks.chromeNode.deep': () => chromeNode(bookmarks, '0', true),
  'bookmarks.chromeNode.link': () => chromeNode(bookmarks, bookmarkId('https://a.test/')),
  'bookmarks.chromeNode.missing': () => chromeNode(bookmarks, bookmarkId('https://gone.test/')),
  'bookmarks.chromeChildren.root': () => chromeChildren(bookmarks, '0'),
  'bookmarks.chromeChildren.other': () => chromeChildren(bookmarks, '2'),
  'bookmarks.chromeChildren.bad': () => chromeChildren(bookmarks, 'not-an-id'),
  'bookmarks.recentBookmarks': () => recentBookmarks(bookmarks, 2),
  'bookmarks.bookmarkId': () => bookmarkId('https://a.test/'),
  'bookmarks.urlOfId': () => urlOfId(bookmarkId('https://a.test/')),
  'bookmarks.urlOfId.bad': () => urlOfId('not-an-id'),
  'history.historyItems': () => historyItems(visits),
  'history.searchHistory.text': () => searchHistory(visits, { text: 'example' }, 10_000),
  'history.searchHistory.range': () => searchHistory(visits, { startTime: 1_500, endTime: 2_500 }, 10_000),
  'history.visitItems': () => visitItems(visits, 'https://example.com/'),
  'history.topSites': () => topSites(visits, 2),
  'history.historyId': () => historyId('https://example.com/'),
  'history.urlOfHistoryId': () => urlOfHistoryId(historyId('https://example.com/')),
  'history.urlOfHistoryId.bad': () => urlOfHistoryId('not-an-id'),
  'sessions.sessionIdFor': () => tabId,
  'sessions.closedTabOf': () => closedTabOf(tabId),
  [`sessions.closedTabOf.bad`]: () => closedTabOf('not-an-id'),
  'sessions.recentlyClosed': () => recentlyClosed(closed, { maxResults: 5, showsUrl: () => true }),
  'sessions.recentlyClosed.hidden': () => recentlyClosed(closed, { maxResults: 5, showsUrl: () => false })
}

const answers = (): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [name, read] of Object.entries(CASES)) out[name] = read()
  return out
}

test('the pure layer answers what the snapshot says, case by case', () => {
  const actual = answers()
  // Both sides are compared in the marker-encoded form. JSON.parse's reviver *deletes* a key whose value
  // comes back undefined, which is how "the case list changed" appeared while every answer was the same.
  const normalised = JSON.parse(
    JSON.stringify(actual, (key, value) => (value === undefined ? UNDEFINED : value))
  ) as Record<string, unknown>
  if (WRITE) {
    fs.writeFileSync(SNAPSHOT, `${JSON.stringify(normalised, null, 2)}
`)
    return
  }
  assert.equal(fs.existsSync(SNAPSHOT), true, `missing snapshot: ${SNAPSHOT} (run with SHIMS_BASELINE=write)`)
  const expected = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) as Record<string, unknown>
  assert.deepEqual(Object.keys(normalised).sort(), Object.keys(expected).sort(), 'the case list itself changed')
  for (const name of Object.keys(expected)) {
    assert.deepEqual(normalised[name], expected[name], `the answer for ${name} changed`)
  }
})

test('the snapshot is deterministic: two runs agree', () => {
  assert.deepEqual(answers(), answers())
})
