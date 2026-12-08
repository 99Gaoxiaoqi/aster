/**
 * @kind behavior
 *
 * Removing a skill has to take its runs with it: the running turn, and the ones queued behind it with
 * the same skill - those start by reading the file that is about to go, so leaving them is only delaying
 * the same failure to a moment further from the click.
 *
 * The stop itself is `stop()` in the agent - the one stop that waits for the tool calls still holding the
 * run - and the ceiling is a race around it (`SKILL_REMOVAL_STOP_MS`). It is not tested here: a helper
 * that watched `status` would be green the instant `status` was set, which is why it was deleted.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { planSkillRemoval, removalStopReason } from '../src/agent/skill-run-removal.js'

test('the running turn is stopped when it is using that skill', () => {
  assert.deepEqual(planSkillRemoval('report', [], 'report'), { stopRunning: true, dropped: [] })
})

test('a different skill is left alone', () => {
  assert.deepEqual(planSkillRemoval('other', [], 'report'), { stopRunning: false, dropped: [] })
  assert.deepEqual(planSkillRemoval(null, [], 'report'), { stopRunning: false, dropped: [] })
})

test('queued runs of the same skill go with it, in order', () => {
  const queue = [
    { id: 'a', skill: 'report' },
    { id: 'b', skill: 'other' },
    { id: 'c', skill: 'report' },
    { id: 'd' }
  ]
  assert.deepEqual(planSkillRemoval(null, queue, 'report').dropped, ['a', 'c'])
})

test('only a completed stop may claim the run stopped', () => {
  assert.equal(removalStopReason({ stopped: true, status: 'stopped' }), 'skill-removed')
  assert.equal(removalStopReason(null), 'skill-removed-requested', 'the 2s ceiling went first')
  assert.equal(removalStopReason({ stopped: true, status: 'gave-up' }), 'skill-removed-requested', 'tried, never confirmed')
  assert.equal(removalStopReason({ stopped: true, status: 'stopped' }, true), 'skill-removed-requested', 'a stop that threw')
})

test('a running turn with nothing in flight stopped cleanly - the window measured that as common', () => {
  assert.equal(removalStopReason({ stopped: true, status: 'nothing-to-stop' }), 'skill-removed')
})

test('a plan that disagrees with the status is recorded, not swallowed', () => {
  assert.equal(removalStopReason({ stopped: false, status: 'nothing-to-stop' }), 'skill-removed-inconsistent')
})
