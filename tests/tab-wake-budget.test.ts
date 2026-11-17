/**
 * @kind regression
 *
 * The wake budget: who gets a live page, who is put to sleep, and what the caller is told when there is
 * no room. Every case below is one of the ways a quota feature goes quietly wrong - the tab that asked
 * is the one evicted, a pinned tab is sacrificed, or a request that cannot be served waits forever and
 * looks the same as one that was dropped.
 *
 * The negative cases are the ones that matter: a planner that always suspends the oldest tab still
 * passes the "made room" case, and a planner that never queues still passes "wake succeeded". Both are
 * pinned here.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_WAKE_LIMITS,
  hasTimedOut,
  planWake,
  type WakeTab,
} from '../src/main/tab-wake-budget';

const tab = (overrides: Partial<WakeTab> & { id: string }): WakeTab => ({
  agent: false,
  awake: true,
  lastActiveAt: 0,
  ...overrides
});

test('a tab wakes without suspending anything while there is room', () => {
  const tabs = [tab({ id: 'a', lastActiveAt: 1 }), tab({ id: 'b', awake: false })]
  const plan = planWake(tabs, 'b', DEFAULT_WAKE_LIMITS)
  assert.deepEqual(plan, { outcome: 'wake', wake: 'b', suspend: [] })
});

test('at the total limit the least recently active tab is suspended, and the request never evicts itself', () => {
  const tabs = Array.from({ length: DEFAULT_WAKE_LIMITS.totalAwake }, (_, index) =>
    tab({ id: `t${index}`, lastActiveAt: index })
  )
  // The requester is the newest tab in the strip: a planner that sorts the whole list would pick it.
  tabs.push(tab({ id: 'asking', awake: false, lastActiveAt: 9_999 }))

  const plan = planWake(tabs, 'asking', DEFAULT_WAKE_LIMITS)
  assert.equal(plan.outcome, 'wake')
  assert.deepEqual(plan.outcome === 'wake' ? plan.suspend : [], ['t0'])
});

test('a pinned tab is never the one suspended', () => {
  const tabs = [
    tab({ id: 'pinned', pinned: true, lastActiveAt: 0 }),
    tab({ id: 'plain', lastActiveAt: 1 })
  ]
  const plan = planWake([...tabs, tab({ id: 'asking', awake: false })], 'asking', {
    ...DEFAULT_WAKE_LIMITS,
    totalAwake: 2
  })
  // The pinned tab is older, so an eviction that ignored the pin would choose it.
  assert.deepEqual(plan.outcome === 'wake' ? plan.suspend : [], ['plain'])
});

test('with nothing evictable the request is queued, not silently dropped', () => {
  const tabs = [
    tab({ id: 'pinned', pinned: true }),
    tab({ id: 'asking', awake: false })
  ]
  const plan = planWake(tabs, 'asking', { ...DEFAULT_WAKE_LIMITS, totalAwake: 1 })
  assert.deepEqual(plan, { outcome: 'queue', wake: 'asking', reason: 'no-candidate' });
});

test('the agent budget is its own: a user tab does not consume it, and an agent tab cannot exceed it', () => {
  const tabs = [
    ...Array.from({ length: 10 }, (_, index) => tab({ id: `agent${index}`, agent: true, lastActiveAt: index })),
    tab({ id: 'user', lastActiveAt: 5 }),
    tab({ id: 'asking', agent: true, awake: false, lastActiveAt: 99 })
  ]
  const plan = planWake(tabs, 'asking', DEFAULT_WAKE_LIMITS)
  // Only an agent tab may be suspended to free agent budget - giving up the user's tab would not help.
  assert.deepEqual(plan.outcome === 'wake' ? plan.suspend : [], ['agent0'])
});

test('an unknown tab is refused instead of woken', () => {
  assert.deepEqual(planWake([], 'ghost'), { outcome: 'refuse', wake: 'ghost', reason: 'unknown-tab' });
});

test('asking for a tab that is already awake is reported, not treated as a new wake', () => {
  // Returning "wake" here would make the caller suspend a tab it did not need to.
  const plan = planWake([tab({ id: 'a' })], 'a')
  assert.deepEqual(plan, { outcome: 'refuse', wake: 'a', reason: 'already-awake' })
});

test('a queued request times out on its own clock, and a future timestamp is not an expired one', () => {
  const queuedAt = 1_000_000
  assert.equal(hasTimedOut(queuedAt, queuedAt + DEFAULT_WAKE_LIMITS.decisionTimeoutMs - 1), false)
  assert.equal(hasTimedOut(queuedAt, queuedAt + DEFAULT_WAKE_LIMITS.decisionTimeoutMs), true)
  // A clock that moved backwards must not read as "waited long enough".
  assert.equal(hasTimedOut(queuedAt, queuedAt - 1), false)
  assert.equal(hasTimedOut(Number.NaN, queuedAt), false)
});
