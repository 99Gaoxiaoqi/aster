/**
 * @kind regression
 *
 * The drag model decides three things at once - order, pin state and group membership - and a mistake in
 * any of them is a tab that moves somewhere the person did not aim at. These tests state the arrangement
 * that should result, not the arithmetic: every expectation is a full order or a final triples, so a
 * changed canonicalisation (pinned first) fails a test rather than passing quietly.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeDropTarget, planTabDrop, type DraggableTab, type DropTarget } from '../src/shared/tab-drag'

const tab = (id: number, over: Partial<DraggableTab> = {}): DraggableTab => ({
  id,
  agent: false,
  pinned: false,
  groupId: null,
  ...over
})

/** A plain strip: 1, 2, 3 ungrouped. */
const plain = (): DraggableTab[] => [tab(1), tab(2), tab(3)]

const target = (over: Partial<DropTarget> = {}): DropTarget => ({
  pinned: false,
  groupId: null,
  beforeId: null,
  ...over
})

test('dropping a row before another row reorders only those two', () => {
  const plan = planTabDrop(plain(), 3, target({ beforeId: 1 }))
  assert.ok(plan !== null)
  assert.deepEqual(plan.order, [3, 1, 2])
  assert.equal(plan.pinned, false)
  assert.equal(plan.groupId, null)
})

test('dropping onto the row being dragged is a refusal, not a one-step jump', () => {
  assert.equal(planTabDrop(plain(), 2, target({ beforeId: 2 })), null)
})

test('a pinned drop clears group membership and joins the fixed block', () => {
  const tabs = [tab(1, { pinned: true }), tab(2, { groupId: 'g1' }), tab(3)]
  const plan = planTabDrop(tabs, 2, target({ pinned: true }))
  assert.ok(plan !== null)
  assert.equal(plan.pinned, true)
  assert.equal(plan.groupId, null)
  // Pinned tabs are canonicalised to the front, in their own order.
  assert.deepEqual(plan.order, [1, 2, 3])
})

test('a pinned drop before a tile lands in that tile position', () => {
  const tabs = [tab(1, { pinned: true }), tab(2, { pinned: true }), tab(3)]
  const plan = planTabDrop(tabs, 2, target({ pinned: true, beforeId: 1 }))
  assert.ok(plan !== null)
  assert.deepEqual(plan.order, [2, 1, 3])
})

test('a pinned drop with no row appends to the end of the fixed block', () => {
  const tabs = [tab(1), tab(2, { pinned: true }), tab(3, { pinned: true })]
  const plan = planTabDrop(tabs, 1, target({ pinned: true }))
  assert.ok(plan !== null)
  assert.deepEqual(plan.order, [2, 3, 1])
})

test('dragging a tile out onto a plain row unpins it and lands before that row', () => {
  const tabs = [tab(1, { pinned: true }), tab(2), tab(3)]
  const plan = planTabDrop(tabs, 1, target({ beforeId: 3 }))
  assert.ok(plan !== null)
  assert.equal(plan.pinned, false)
  assert.equal(plan.groupId, null)
  assert.deepEqual(plan.order, [2, 1, 3])
})

test('dropping a tile onto a grouped row both unpins it and joins that group', () => {
  const tabs = [tab(1, { pinned: true }), tab(2, { groupId: 'g1' }), tab(3, { groupId: 'g1' })]
  const plan = planTabDrop(tabs, 1, target({ groupId: 'g1', beforeId: 3 }))
  assert.ok(plan !== null)
  assert.equal(plan.pinned, false)
  assert.equal(plan.groupId, 'g1')
  assert.deepEqual(plan.order, [2, 1, 3])
})

test('dropping on a group header appends after that group, not after the whole strip', () => {
  const tabs = [tab(1, { groupId: 'g1' }), tab(2), tab(3, { groupId: 'g1' }), tab(4)]
  const plan = planTabDrop(tabs, 2, target({ groupId: 'g1' }))
  assert.ok(plan !== null)
  assert.equal(plan.groupId, 'g1')
  // After 3, which is the last g1 tab in the unpinned order.
  assert.deepEqual(plan.order, [1, 3, 2, 4])
})

test('dropping on the ungrouped header takes a tab out of its group', () => {
  const tabs = [tab(1, { groupId: 'g1' }), tab(2), tab(3, { groupId: 'g1' })]
  const plan = planTabDrop(tabs, 1, target({ groupId: null }))
  assert.ok(plan !== null)
  assert.equal(plan.groupId, null)
  assert.deepEqual(plan.order, [2, 3, 1])
})

test('an agent tab cannot be dragged, and an unknown tab is refused', () => {
  const tabs = [tab(1), tab(2, { agent: true })]
  assert.equal(planTabDrop(tabs, 2, target({ beforeId: 1 })), null)
  assert.equal(planTabDrop(tabs, 99, target()), null)
})

test('the plan contains every user tab exactly once and no agent tab', () => {
  const tabs = [tab(1), tab(2, { agent: true }), tab(3, { pinned: true }), tab(4, { groupId: 'g1' })]
  const plan = planTabDrop(tabs, 1, target({ groupId: 'g1' }))
  assert.ok(plan !== null)
  assert.deepEqual([...plan.order].sort((a, b) => a - b), [1, 3, 4])
  assert.ok(!plan.order.includes(2))
})

test('a malformed target is refused instead of defaulting to a move', () => {
  assert.equal(normalizeDropTarget(null), null)
  assert.equal(normalizeDropTarget('pinned'), null)
  assert.equal(normalizeDropTarget({ groupId: 'g1', beforeId: 1 }), null, 'pinned is required')
  assert.deepEqual(normalizeDropTarget({ pinned: true, groupId: '', beforeId: null }), {
    pinned: true,
    groupId: null,
    beforeId: null
  })
  assert.deepEqual(normalizeDropTarget({ pinned: false, groupId: ' g1 ', beforeId: 4.5 }), {
    pinned: false,
    groupId: 'g1',
    beforeId: null
  })
})
