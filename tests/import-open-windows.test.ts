import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowserManager } from '../src/main/browser-manager.js'
import { openArcSidebar, openSourceWindows, type ImportWindow } from '../src/main/import/open-windows.js'
import type { ArcSidebar } from '../src/main/import/arc-sidebar.js'
import type { SessionWindow } from '../src/main/import/snss.js'

/**
 * The move out of the composition root must keep the two import shapes: a source window's groups and
 * pinned tabs, and an Arc sidebar's spaces. The fake window records exactly the calls the real one
 * receives, so the test observes the result instead of reading the moved source.
 */
const windowWith = (events: string[]): ImportWindow & { browser: BrowserManager } => {
  let id = 1
  const browser = {
    createGroup: (name: string, color: string) => {
      events.push(`group:${name}:${color}`)
      return { id: `g${id}` }
    },
    createTab: (options: { url: string; pinned?: boolean; groupId?: string }, profileId?: string) => {
      events.push(`tab:${profileId}:${options.url}:${options.pinned === true}:${options.groupId ?? ''}`)
      return { id: id++, url: options.url }
    },
    activate: (tabId: number) => events.push(`activate:${tabId}`)
  } as unknown as BrowserManager
  return {
    browser,
    win: { show: () => events.push('show'), focus: () => events.push('focus') }
  }
}

test('source windows keep their groups, pinned tabs and selected tab', () => {
  const events: string[] = []
  const first = windowWith(events)
  const second = windowWith(events)
  const remembered: Array<{ spaceId: string; urls: readonly string[]; activeAt: number }> = []
  const deps = {
    activeProfileId: () => 'p1',
    ensureRegularWindow: () => first,
    openRegularWindow: () => second,
    rememberImportedTabs: (spaceId: string, urls: readonly string[], activeAt: number) => {
      remembered.push({ spaceId, urls, activeAt })
    },
    groupColors: ['sky', 'mint'] as const
  }
  const sourceWindows = [
    {
      activeIndex: 1,
      tabs: [
        { url: 'https://a.test/', group: { key: 'work', title: 'Work', colorIndex: 1 } },
        { url: 'https://pinned.test/', pinned: true }
      ]
    },
    { activeIndex: 0, tabs: [{ url: 'https://b.test/' }] }
  ] as unknown as readonly SessionWindow[]

  assert.equal(openSourceWindows(deps, sourceWindows, 'p1', 's1'), 3)
  assert.deepEqual(events, [
    'group:Work:mint',
    'tab:p1:https://a.test/:false:g1',
    'tab:p1:https://pinned.test/:true:',
    'activate:2',
    'tab:p1:https://b.test/:false:',
    'activate:1',
    'show',
    'focus'
  ])
  assert.deepEqual(remembered, [
    {
      spaceId: 's1',
      urls: ['https://a.test/', 'https://pinned.test/', 'https://b.test/'],
      activeAt: 1
    }
  ])
})

test('an Arc sidebar becomes spaces with favorites pinned in the first one', () => {
  const events: string[] = []
  const context = windowWith(events)
  const remembered: Array<{ spaceId: string; urls: readonly string[] }> = []
  const deps = {
    activeProfileId: () => 'default',
    ensureRegularWindow: () => context,
    openRegularWindow: () => context,
    rememberImportedTabs: (spaceId: string, urls: readonly string[]) => {
      remembered.push({ spaceId, urls })
    },
    groupColors: ['sky'] as const,
    arcSpaceColours: ['sky', 'mint'] as const,
    spaces: () => ({
      create: (name: string, colour: string) => {
        events.push(`space:${name}:${colour}`)
        return { id: `s-${name}` }
      }
    })
  }
  const sidebar: ArcSidebar = {
    favorites: [{ url: 'https://fav.test/', title: 'Fav' }],
    spaces: [
      { name: 'One', pinned: [{ url: 'https://one.test/', title: 'One' }], today: [] },
      { name: 'Two', pinned: [], today: [{ url: 'https://two.test/', title: 'Two' }] }
    ]
  }

  assert.equal(openArcSidebar(deps as never, sidebar, 'default', null), 3)
  assert.deepEqual(events, [
    'space:One:sky',
    'tab:default:https://fav.test/:true:',
    'tab:default:https://one.test/:true:',
    'space:Two:mint',
    'tab:default:https://two.test/:false:'
  ])
  assert.deepEqual(remembered, [
    { spaceId: 's-One', urls: ['https://fav.test/', 'https://one.test/'] },
    { spaceId: 's-Two', urls: ['https://two.test/'] }
  ])
})
