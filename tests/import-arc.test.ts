/**
 * @kind regression
 *
 * Arc's sidebar is not its last session: its open tabs live in `StorableSidebar.json` as spaces with
 * pinned and Today containers. This fixture is that shape (items keyed, ordered by `childrenIds`, a
 * profile descriptor), and it pins both sides of Arc's divider plus the shared Favorites.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { readArcSidebar } from '../src/main/import/arc-sidebar'
import type { SourceIo } from '../src/main/import/sources'

const ROOT = 'C:\\Arc\\User Data'
const FILE = 'C:\\Arc\\StorableSidebar.json'

const sidebar = {
  sidebar: {
    containers: [
      { global: {} },
      {
        spaces: [
          {
            title: 'Work',
            containerIDs: ['pinned', 'pinned-container', 'unpinned', 'today-container'],
            profile: { default: {} }
          },
          {
            title: 'Personal',
            containerIDs: ['pinned', 'personal-pinned'],
            profile: { default: {} }
          },
          {
            title: 'Someone else',
            containerIDs: ['pinned', 'other-pinned'],
            profile: { custom: { directoryBasename: 'Profile 1' } }
          }
        ],
        items: [
          { id: 'pinned-container', data: { list: {} } },
          { id: 'today-container', data: { list: {} } },
          { id: 'personal-pinned', data: { list: {} } },
          // A folder inside the pinned container, and its tab: folded in order.
          { id: 'folder', parentID: 'pinned-container', title: 'Docs', data: { list: {} } },
          {
            id: 'pinned-tab',
            parentID: 'folder',
            data: { tab: { savedURL: 'https://pinned.example', savedTitle: 'Pinned page' } }
          },
          {
            id: 'today-tab',
            parentID: 'today-container',
            data: { tab: { savedURL: 'https://today.example', savedTitle: 'Today page' } }
          },
          // Arc's non-page items are not tabs.
          { id: 'note', parentID: 'today-container', data: { note: { text: 'remember' } } },
          { id: 'fav-container', data: { list: {} } },
          {
            id: 'fav-tab',
            parentID: 'fav-container',
            data: { tab: { savedURL: 'https://favorite.example', savedTitle: 'Favorite' } }
          }
        ],
        topAppsContainerIDs: [{ default: {} }, 'fav-container']
      }
    ]
  }
}

const io = (text: string | null): SourceIo => ({
  exists: (path) => path === FILE,
  readText: (path) => (path === FILE ? text : null),
  readdir: () => [],
  mtime: () => 0
})

test('a profile’s spaces keep their pinned tabs, Today tabs and the shared Favorites', () => {
  const read = readArcSidebar(ROOT, 'Default', io(JSON.stringify(sidebar)))
  assert.ok(read !== null)
  assert.deepEqual(
    read?.spaces.map((space) => [space.name, space.pinned.map((tab) => tab.url), space.today.map((tab) => tab.url)]),
    [
      ['Work', ['https://pinned.example'], ['https://today.example']],
      ['Personal', [], []]
    ]
  )
  assert.deepEqual(read?.favorites.map((tab) => tab.url), ['https://favorite.example'])
})

test('another profile’s spaces are not read into this one', () => {
  const read = readArcSidebar(ROOT, 'Profile 1', io(JSON.stringify(sidebar)))
  assert.deepEqual(read?.spaces.map((space) => space.name), ['Someone else'])
  assert.deepEqual(read?.favorites, [])
})

test('no file, bad JSON, or another format is null rather than an empty sidebar', () => {
  assert.equal(readArcSidebar(ROOT, 'Default', io(null)), null)
  assert.equal(readArcSidebar(ROOT, 'Default', io('{')), null)
  assert.equal(readArcSidebar(ROOT, 'Default', io('{"sidebar":{}}')), null)
  assert.equal(readArcSidebar(ROOT, 'Default', io('{"other":{}}')), null)
})
