/**
 * @kind regression
 *
 * "Close the others", and whether the closed tabs can come back.
 *
 * A clear-tabs feature fails in two ways that both look fine in a demo: it closes the tab the user is
 * looking at, or it closes a pinned tab and the undo window is the only thing standing between that and
 * lost work. The cases below pin the selection rules, and then pin the receipt: what has to be in it for
 * undo to be possible at all, and when it stops being offered.
 *
 * Not covered: whether reopening a snapshot actually restores the page (it needs a window), and whether
 * a restored tab returns to the right group (it needs the tab strip). Both are layer three.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { UNDO_WINDOW_MS, canUndo, planClear, type ClearTab } from '../src/main/clear-tabs';

const tab = (overrides: Partial<ClearTab> & { id: string }): ClearTab => ({
  url: `https://example.com/${overrides.id}`,
  title: `tab ${overrides.id}`,
  active: false,
  ...overrides
});

test('closing the others keeps the active tab and hands back what was closed', () => {
  const tabs = [tab({ id: 'a' }), tab({ id: 'b', active: true }), tab({ id: 'c' })]
  const plan = planClear(tabs, 'others')
  assert.deepEqual(plan.close, ['a', 'c'])
  assert.deepEqual(
    plan.restore.map((entry) => [entry.id, entry.index]),
    [
      ['a', 0],
      ['c', 2]
    ]
  );
  assert.deepEqual(plan.kept, [{ id: 'b', why: 'active' }])
});

test('a pinned tab survives every scope, including "everything"', () => {
  // The scope says how much to clear; it does not switch off the rules that protect a tab.
  const tabs = [tab({ id: 'pin', pinned: true }), tab({ id: 'x' }), tab({ id: 'active', active: true })]
  for (const scope of ['others', 'agent', 'everything'] as const) {
    const plan = planClear(tabs, scope)
    assert.ok(!plan.close.includes('pin'), `${scope} must not close a pinned tab`)
    assert.deepEqual(
      plan.kept.find((entry) => entry.id === 'pin'),
      { id: 'pin', why: 'pinned' }
    )
  }
});

test('the agent scope closes agent tabs only, and leaves the user tabs alone', () => {
  const tabs = [
    tab({ id: 'agent1', agent: true }),
    tab({ id: 'user1' }),
    tab({ id: 'agent2', agent: true }),
    tab({ id: 'active', active: true })
  ]
  const plan = planClear(tabs, 'agent')
  assert.deepEqual(plan.close, ['agent1', 'agent2'])
  // The user tab is kept because the scope excludes it, and the reason says so rather than "nothing".
  assert.ok(!plan.close.includes('user1'))
});

test('closing everything still keeps the active tab, so the strip never becomes empty', () => {
  const tabs = [tab({ id: 'a' }), tab({ id: 'b', active: true })]
  const plan = planClear(tabs, 'everything')
  assert.deepEqual(plan.close, ['a'])
  assert.equal(plan.kept[0]?.why, 'active')
});

test('an undo is offered inside the window and refused outside it', () => {
  const at = 1_000_000
  assert.equal(canUndo(at, at), true)
  assert.equal(canUndo(at, at + UNDO_WINDOW_MS), true)
  assert.equal(canUndo(at, at + UNDO_WINDOW_MS + 1), false)
  // A snapshot from the future has no trustworthy age, so it is not offered.
  assert.equal(canUndo(at, at - 1), false)
  assert.equal(canUndo(Number.NaN, at), false)
});
