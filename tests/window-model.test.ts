/**
 * @kind behavior
 *
 * The window model's pure rules: which kind of window a link opens, where a Little Window sits, and
 * what a private partition is called. These are the decisions the main process and the tests both
 * read, so they are asserted here rather than inferred from a running Electron.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LITTLE_DEFAULT,
  LITTLE_MIN,
  isAgentVisibleWindow,
  isRestorableWindow,
  littleWindowBounds,
  parseNewWindowTarget,
  privatePartitionFor,
  routeWindowOpen
} from '../src/shared/window-model.js'

test('a foreground link opens a foreground tab in the same window', () => {
  assert.deepEqual(routeWindowOpen('regular', 'foreground-tab', 'little'), { kind: 'tab', active: true })
  assert.deepEqual(routeWindowOpen('regular', 'background-tab', 'little'), { kind: 'tab', active: false })
})

test('a new window becomes a Little Window by default, or a tab when the setting says so', () => {
  assert.deepEqual(routeWindowOpen('regular', 'new-window', 'little'), { kind: 'little' })
  assert.deepEqual(routeWindowOpen('regular', 'other', 'little'), { kind: 'little' })
  assert.deepEqual(routeWindowOpen('regular', 'new-window', 'tab'), { kind: 'tab', active: true })
})

test('a private window never routes a popup into another window', () => {
  // The popup inherits the private session only while it stays in this window; sending it to a
  // regular or Little window would leave the private session behind and write the page to disk.
  assert.deepEqual(routeWindowOpen('private', 'new-window', 'little'), { kind: 'tab', active: true })
  assert.deepEqual(routeWindowOpen('private', 'other', 'tab'), { kind: 'tab', active: true })
  assert.deepEqual(routeWindowOpen('private', 'background-tab', 'little'), { kind: 'tab', active: false })
})

test('a Little Window replaces its single page instead of opening a second tab', () => {
  for (const disposition of ['foreground-tab', 'background-tab', 'new-window', 'other']) {
    assert.deepEqual(routeWindowOpen('little', disposition, 'little'), { kind: 'same' })
  }
})

test('save-to-disk is refused, not turned into a navigation', () => {
  assert.deepEqual(routeWindowOpen('regular', 'save-to-disk', 'little'), { kind: 'ignore' })
  assert.deepEqual(routeWindowOpen('private', 'save-to-disk', 'tab'), { kind: 'ignore' })
})

test('a Little Window is centred on the work area under the pointer', () => {
  const bounds = littleWindowBounds({ x: 100, y: 50, width: 1200, height: 800 })
  assert.equal(bounds.width, LITTLE_DEFAULT.width)
  assert.equal(bounds.height, LITTLE_DEFAULT.height)
  assert.equal(bounds.x, 100 + (1200 - bounds.width) / 2)
  assert.equal(bounds.y, 50 + (800 - bounds.height) / 2)
})

test('a requested size is honoured but clamped, and a position is never taken from the page', () => {
  const small = littleWindowBounds({ x: 0, y: 0, width: 1600, height: 900 }, { width: 200, height: 100 })
  assert.equal(small.width, LITTLE_MIN.width)
  assert.equal(small.height, LITTLE_MIN.height)

  const huge = littleWindowBounds({ x: 0, y: 0, width: 400, height: 300 }, { width: 4000, height: 3000 })
  assert.equal(huge.width, 400)
  assert.equal(huge.height, 300)
})

test('a private partition has no persist prefix and is unique per window', () => {
  const a = privatePartitionFor('window-a')
  const b = privatePartitionFor('window-b')
  assert.equal(a, 'aster-private-window-a')
  assert.notEqual(a, b)
  assert.ok(!a.startsWith('persist:'), 'a persist: prefix would write the private session to disk')
})

test('only regular windows are restored or visible to the agent', () => {
  assert.equal(isRestorableWindow('regular'), true)
  assert.equal(isRestorableWindow('private'), false)
  assert.equal(isRestorableWindow('little'), false)
  assert.equal(isAgentVisibleWindow('regular'), true)
  assert.equal(isAgentVisibleWindow('private'), false)
  assert.equal(isAgentVisibleWindow('little'), false)
})

test('an unknown persisted target falls back to the safe Little Window', () => {
  assert.equal(parseNewWindowTarget('tab'), 'tab')
  assert.equal(parseNewWindowTarget('little'), 'little')
  assert.equal(parseNewWindowTarget('window'), 'little')
  assert.equal(parseNewWindowTarget(undefined), 'little')
})
