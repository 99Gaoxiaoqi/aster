/**
 * @kind behavior
 *
 * Two files learned about multiple windows: `session.json` (a list of snapshots) and `window.json`
 * (bounds per window). Both must still read the single-object shape every existing install has, or an
 * upgrade silently loses the tabs and the window's place.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EMPTY_SESSION,
  SESSION_WINDOWS_VERSION,
  parseSessionWindows,
  serializeSessionWindows
} from '../src/shared/tab-session.js'
import {
  DEFAULT_WINDOW_STATE,
  parseWindowStates,
  serializeWindowStates
} from '../src/main/window-state.js'

test('a single-window session file still parses as one window', () => {
  const file = parseSessionWindows({ tabs: [{ url: 'https://a.test/', pinned: true }], activeIndex: 0 })
  assert.equal(file.windows.length, 1)
  assert.deepEqual(file.windows[0]?.tabs, [{ url: 'https://a.test/', pinned: true }])
  assert.equal(file.activeWindow, 0)
})

test('a window list parses each snapshot and clamps the active window', () => {
  const file = parseSessionWindows({
    version: SESSION_WINDOWS_VERSION,
    windows: [
      { tabs: ['https://a.test/'], activeIndex: 0 },
      { tabs: [{ url: 'https://b.test/', pinned: true }], groups: [], activeIndex: 3 }
    ],
    activeWindow: 9
  })
  assert.equal(file.windows.length, 2)
  assert.deepEqual(file.windows[1]?.tabs, [{ url: 'https://b.test/', pinned: true }])
  assert.equal(file.windows[1]?.activeIndex, 0, 'an out-of-range index would activate no tab')
  assert.equal(file.activeWindow, 1, 'the active window is clamped into the list')
})

test('an empty window list is one empty window, not a browser with none', () => {
  const file = parseSessionWindows({ version: SESSION_WINDOWS_VERSION, windows: [] })
  assert.deepEqual(file.windows, [EMPTY_SESSION])
  assert.equal(file.activeWindow, 0)
})

test('a written window list names its version and keeps every snapshot', () => {
  const written = serializeSessionWindows({
    windows: [
      { tabs: [{ url: 'https://a.test/' }], groups: [], activeIndex: 0 },
      { tabs: [{ url: 'https://b.test/', pinned: true }], groups: [], activeIndex: 0 }
    ],
    activeWindow: 1
  })
  assert.equal(written.version, SESSION_WINDOWS_VERSION)
  assert.equal(written.windows.length, 2)
  assert.deepEqual(written.windows[1]?.tabs, [{ url: 'https://b.test/', pinned: true }])
  assert.equal(written.activeWindow, 1)
})

test('window bounds still read the single-object file and gain the list shape', () => {
  assert.deepEqual(parseWindowStates({ width: 1000, height: 700, maximized: true }), [
    { width: 1000, height: 700, maximized: true, fullscreen: false }
  ])
  const list = parseWindowStates({
    windows: [
      { width: 900, height: 600, maximized: false, fullscreen: false },
      { width: 1200, height: 800, x: 40, y: 50, maximized: false, fullscreen: false }
    ]
  })
  assert.equal(list.length, 2)
  assert.equal(list[1]?.x, 40)
  assert.deepEqual(parseWindowStates({ windows: [] }), [DEFAULT_WINDOW_STATE])
})

test('serialising bounds writes only the window list', () => {
  const written = serializeWindowStates([
    { width: 900, height: 600, maximized: false, fullscreen: false },
    { width: 1200, height: 800, maximized: true, fullscreen: false }
  ])
  assert.deepEqual(Object.keys(written), ['windows'])
  assert.equal(written.windows.length, 2)
})
