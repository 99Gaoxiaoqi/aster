import assert from 'node:assert/strict'
import test from 'node:test'

import { EMPTY_SELECTION, pickTab, tabsToClose } from '../src/renderer/src/tab-selection.js'

/**
 * @kind behavior
 *
 * Ctrl+W with several tabs picked closes them all and one Undo brings them back, so the selection has
 * to be a list with a stable order - not "the highlighted row". Shift takes the run between the anchor
 * and the click, because that is how every file list on the platform behaves.
 */

const order = [10, 20, 30, 40, 50]

test('a plain click replaces the selection and becomes the anchor', () => {
  assert.deepEqual(pickTab({ ids: [10, 20], anchor: 20 }, 40, order, 'replace'), { ids: [40], anchor: 40 })
})

test('Ctrl toggles one row without disturbing the others', () => {
  const first = pickTab(EMPTY_SELECTION, 10, order, 'toggle')
  const second = pickTab(first, 30, order, 'toggle')
  assert.deepEqual(second, { ids: [10, 30], anchor: 30 })
  const off = pickTab(second, 10, order, 'toggle')
  assert.deepEqual(off, { ids: [30], anchor: 10 })
})

test('Shift takes the run in drawing order, upward as well as downward', () => {
  const anchor = { ids: [20], anchor: 20 }
  assert.deepEqual(pickTab(anchor, 50, order, 'range').ids, [20, 30, 40, 50])
  assert.deepEqual(pickTab({ ids: [40], anchor: 40 }, 20, order, 'range').ids, [20, 30, 40])
  // The anchor stays put: a second Shift-click widens from the original row, not from the last one.
  const widened = pickTab(pickTab(anchor, 30, order, 'range'), 50, order, 'range')
  assert.deepEqual(widened, { ids: [20, 30, 40, 50], anchor: 20 })
})

test('a row that is not in the visible order cannot be selected', () => {
  assert.deepEqual(pickTab({ ids: [10], anchor: 10 }, 99, order, 'toggle'), EMPTY_SELECTION)
})

test('Ctrl+W closes the picked tabs, or the one in front', () => {
  assert.deepEqual(tabsToClose([10, 30], 20), [10, 30])
  assert.deepEqual(tabsToClose([], 20), [20])
  assert.deepEqual(tabsToClose([], null), [])
})
