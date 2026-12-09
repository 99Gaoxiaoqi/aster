/**
 * @kind regression
 *
 * The toolbar's ordering rules, exercised without a window, a bridge or React.
 *
 * These four functions decide what the bar shows, and every case below is one a UI review would not
 * reach: an id that no longer exists, the same id twice, a list longer than the bar can hold, a move
 * off either end. They exist because the bar's contents come from a file on disk, which can be older
 * than the code that reads it.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  TOOLBAR_LIMIT,
  addToolbarId,
  moveToolbarId,
  normalizeToolbarIds,
  removeToolbarId,
  withoutFixedIds,
} from '../src/renderer/src/toolbar-order.js'

const known = new Set(['tabs:create', 'history:open', 'settings:open', 'tabs:close'])

test('an id whose action no longer exists is dropped, not kept as a dead button', () => {
  // A toolbar entry that survived a rename would look live and do nothing when pressed.
  assert.deepEqual(normalizeToolbarIds(['tabs:create', 'removed:action'], known), ['tabs:create'])
})

test('the same id twice collapses to its first position', () => {
  // Two identical buttons make "which one did I press" unanswerable.
  assert.deepEqual(normalizeToolbarIds(['history:open', 'tabs:create', 'history:open'], known), [
    'history:open',
    'tabs:create',
  ])
})

test('the list is capped, and the cap keeps the first entries rather than the last', () => {
  const many = [...known, 'tabs:create', 'tabs:create', 'history:open']
  const result = normalizeToolbarIds(many, new Set([...known, 'tabs:create']))
  assert.ok(result.length <= TOOLBAR_LIMIT, 'the bar grew past its limit: ' + result.length)
  assert.equal(result[0], [...known][0], 'the first entry was dropped instead of the surplus')
})

test('a move off either end is clamped rather than throwing or reordering wrongly', () => {
  const ids = ['a', 'b', 'c']
  assert.deepEqual(moveToolbarId(ids, 0, 99), ['b', 'c', 'a'])
  assert.deepEqual(moveToolbarId(ids, 2, -5), ['c', 'a', 'b'])
  assert.deepEqual(moveToolbarId(ids, 9, 0), ['a', 'b', 'c'], 'an out-of-range source must not change the list')
})

test('moving returns a new array, so React sees a change', () => {
  const ids = ['a', 'b']
  const moved = moveToolbarId(ids, 0, 1)
  assert.notEqual(moved, ids)
  assert.deepEqual(ids, ['a', 'b'], 'the input was mutated')
})

test('adding respects both the known set and the limit, and is idempotent', () => {
  assert.deepEqual(addToolbarId(['a'], 'history:open', known), ['a', 'history:open'])
  assert.deepEqual(addToolbarId(['history:open'], 'history:open', known), ['history:open'])
  assert.deepEqual(addToolbarId(['a'], 'nope', known), ['a'])

  const full = Array.from({ length: TOOLBAR_LIMIT }, (_, index) => 'x' + index)
  assert.deepEqual(addToolbarId(full, 'history:open', known), full, 'the bar accepted a pin past its limit')
})

test('removing an id that is not there leaves the list untouched', () => {
  assert.deepEqual(removeToolbarId(['a', 'b'], 'c'), ['a', 'b'])
  assert.deepEqual(removeToolbarId(['a', 'b'], 'a'), ['b'])
})

test('fixed ids leave the stored list before it is normalised', () => {
  const fixed = new Set(['skills:open', 'history:open'])
  assert.deepEqual(withoutFixedIds(['history:open', 'settings:open', 'skills:open'], fixed), ['settings:open'])
  assert.deepEqual(withoutFixedIds([], fixed), [])
  // Order and duplicates are still the normaliser's job; this only removes the two fixed ids.
  assert.deepEqual(withoutFixedIds(['a', 'b', 'a'], fixed), ['a', 'b', 'a'])
})
