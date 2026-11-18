/**
 * @kind regression
 *
 * The sleep planner: who sleeps, who is named as skipped, and the promise that waking returns to the same page.
 *
 * The cases that matter are the ones a demo would skip: a page that navigated between planning and executing, an
 * agent tab that must not be unloaded mid-task, and a pass with more idle tabs than the cap - where "not idle
 * enough" would be a false reason for the surplus.
 *
 * Not covered: the actual unloading (`suspendedUrl` + `about:blank`) and the reload on wake. Both live in
 * browser-manager.ts, which is not this lane's file; this module only decides, and carries the url to store.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_SLEEP_POLICY,
  planSleep,
  stillSleepable,
  type SleepCandidate,
  type SleepPolicy
} from '../src/main/tab-sleep';

const NOW = 1_700_000_000_000;
const policy: SleepPolicy = { idleMs: 10 * 60_000, maxPerPass: 2, sleepAgentTabs: false };

const tab = (over: Partial<SleepCandidate> & { id: string }): SleepCandidate => ({
  url: `https://example.com/${over.id}`,
  suspended: false,
  pinned: false,
  active: false,
  agent: false,
  lastActiveAt: NOW - 60 * 60_000,
  ...over
});

test('an idle background tab sleeps, and the plan carries the exact url to restore', () => {
  const plan = planSleep([tab({ id: '1', url: 'https://docs.example.com/page#frag' })], NOW, policy);
  assert.deepEqual(plan.sleep, [{ id: '1', url: 'https://docs.example.com/page#frag' }]);
  assert.deepEqual(plan.skipped, []);
});

test('the active tab, a pinned tab, and an internal page are each skipped with their own reason', () => {
  const plan = planSleep(
    [
      tab({ id: '1', active: true }),
      tab({ id: '2', pinned: true }),
      tab({ id: '3', url: 'aster://settings/' }),
      tab({ id: '4', url: '' })
    ],
    NOW,
    policy
  );
  assert.deepEqual(plan.sleep, []);
  const reasons = Object.fromEntries(plan.skipped.map((entry) => [entry.id, entry.reason]));
  assert.equal(reasons['1'], 'active');
  assert.equal(reasons['2'], 'pinned');
  assert.equal(reasons['3'], 'internal-page');
  assert.equal(reasons['4'], 'no-page');
});

test('an agent tab does not sleep unless the policy says so', () => {
  const protectedPlan = planSleep([tab({ id: '1', agent: true })], NOW, policy);
  assert.deepEqual(protectedPlan.sleep, []);
  assert.equal(protectedPlan.skipped[0]?.reason, 'agent-tab');

  const allowedPlan = planSleep([tab({ id: '1', agent: true })], NOW, { ...policy, sleepAgentTabs: true });
  assert.equal(allowedPlan.sleep.length, 1);
});

test('a tab that is already asleep is not planned again', () => {
  const plan = planSleep([tab({ id: '1', suspended: true })], NOW, policy);
  assert.deepEqual(plan.sleep, []);
  assert.equal(plan.skipped[0]?.reason, 'already-asleep');
});

test('the least recently used tabs sleep first, up to the cap', () => {
  const plan = planSleep(
    [
      tab({ id: 'recent', lastActiveAt: NOW - 20 * 60_000 }),
      tab({ id: 'oldest', lastActiveAt: NOW - 5 * 60 * 60_000 }),
      tab({ id: 'middle', lastActiveAt: NOW - 2 * 60 * 60_000 })
    ],
    NOW,
    { ...policy, maxPerPass: 2 }
  );
  assert.deepEqual(
    plan.sleep.map((entry) => entry.id),
    ['oldest', 'middle']
  );
  // The one that did not fit is idle enough; saying "not idle long enough" would be a false reason.
  assert.equal(plan.skipped.find((entry) => entry.id === 'recent')?.reason, 'over-pass-limit');
});

test('a tab that just became active is not slept even if the plan said so', () => {
  // The plan is made, then the person clicks. Re-checking is what keeps the page they are reading on screen.
  const planned = { id: '1', url: 'https://example.com/1' };
  assert.equal(stillSleepable(planned, tab({ id: '1', active: true }), policy), false);
});

test('a tab that navigated after planning is not slept, so waking cannot restore the wrong page', () => {
  const planned = { id: '1', url: 'https://example.com/1' };
  assert.equal(
    stillSleepable(planned, tab({ id: '1', url: 'https://example.com/2' }), policy),
    false
  );
  // The unchanged case is the positive control: the same tab, same url, still fair game.
  assert.equal(stillSleepable(planned, tab({ id: '1', url: 'https://example.com/1' }), policy), true);
});

test('the default policy is idle for half an hour and caps a pass at five', () => {
  assert.equal(DEFAULT_SLEEP_POLICY.idleMs, 30 * 60_000);
  assert.equal(DEFAULT_SLEEP_POLICY.maxPerPass, 5);
  assert.equal(DEFAULT_SLEEP_POLICY.sleepAgentTabs, false);
});
