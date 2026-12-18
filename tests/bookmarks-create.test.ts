/**
 * @kind regression
 *
 * chrome.bookmarks.create against an address that is already saved.
 *
 * Chrome keeps the existing node: same id, title and position, and no onCreated. Aster's flat store
 * would otherwise move the bookmark to the front and overwrite its title, which a sync extension
 * would read back as a change it never asked for.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { Bookmark } from '../src/main/bookmark-store.js'
import { BookmarksAndHistoryShim } from '../src/main/extensions/shims-bookmarks.js'
import type { ShimsHost } from '../src/main/extensions/shims-host.js'

class TestShim extends BookmarksAndHistoryShim {
  changes = 0
  broadcasts: string[] = []

  protected bookmarksChanged(): void {
    this.changes += 1
  }

  protected broadcast(name: string): void {
    this.broadcasts.push(name)
  }

  call(method: string, args: unknown[]): unknown {
    return this.bookmarks(method, args)
  }
}

const harness = (initial: Bookmark[]): { shim: TestShim; rows: Bookmark[]; adds: Array<[string, string]> } => {
  const rows = [...initial]
  const adds: Array<[string, string]> = []
  const host = {
    session: {},
    manager: {},
    bookmarks: () => rows,
    addBookmark: (url: string, title: string) => {
      adds.push([url, title])
      const saved = { url, title, addedAt: 999 }
      rows.unshift(saved)
      return saved
    },
    renameBookmark: () => null,
    removeBookmark: () => false,
    history: () => [],
    addVisit: () => undefined,
    removeVisits: () => 0,
    clearHistory: () => undefined,
    closedTabs: () => [],
    restoreClosed: () => undefined
  } as unknown as ShimsHost
  return { shim: new TestShim(host), rows, adds }
}

test('create for an address already saved returns the existing node and changes nothing', () => {
  const original: Bookmark = { url: 'https://example.test/a', title: 'Original', addedAt: 111 }
  const other: Bookmark = { url: 'https://example.test/b', title: 'Other', addedAt: 222 }
  const { shim, rows, adds } = harness([other, original])

  const node = shim.call('bookmarks.create', [{ title: 'Replacement', url: 'https://example.test/a' }]) as {
    id: string
    title: string
    index: number
    dateAdded: number
  }

  assert.equal(node.title, 'Original', 'the existing title is kept')
  assert.equal(node.dateAdded, 111, 'the existing dateAdded is kept')
  assert.equal(node.index, 1, 'the existing bookmark is not moved to the front')
  assert.deepEqual(rows, [other, original], 'the store is untouched')
  assert.equal(adds.length, 0, 'addBookmark is not called for an existing address')
  assert.equal(shim.changes, 0, 'no change event is emitted')
})

test('create for a new address still saves it and reports a change', () => {
  const { shim, rows, adds } = harness([])
  const node = shim.call('bookmarks.create', [{ title: 'New', url: 'https://example.test/new' }]) as {
    id: string
    title: string
  }
  assert.equal(node.title, 'New')
  assert.deepEqual(adds, [['https://example.test/new', 'New']])
  assert.equal(rows.length, 1)
  assert.equal(shim.changes, 1)
})

test('create still refuses folders and parents outside Other bookmarks', () => {
  const { shim } = harness([])
  assert.throws(() => shim.call('bookmarks.create', [{ title: 'Folder' }]), /bookmark folders are not supported/i)
  assert.throws(
    () => shim.call('bookmarks.create', [{ parentId: '1', title: 'Bar link', url: 'https://example.test/' }]),
    /Bookmark folders are not supported/
  )
})
