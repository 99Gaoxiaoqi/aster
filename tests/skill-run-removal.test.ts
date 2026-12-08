/**
 * @kind behavior
 *
 * Removing a skill has to take its runs with it: the running turn, and the ones queued behind it with
 * the same skill - those start by reading the file that is about to go, so leaving them is only delaying
 * the same failure to a moment further from the click.
 *
 * The stop has a ceiling. The person pressed delete; an engine that does not let go in time must not
 * hold their intent hostage, so past the deadline the removal happens anyway and the record says the
 * stop was requested.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { planSkillRemoval, settleStop } from '../src/agent/skill-run-removal.js'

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

test('a stop that lands is reported as settled', async () => {
  let running = true
  setTimeout(() => (running = false), 10)
  assert.equal(await settleStop(() => !running, 500, 5), 'settled')
})

test('a stop that never lands gives up at the deadline instead of hanging the click', async () => {
  const started = Date.now()
  assert.equal(await settleStop(() => false, 30, 5), 'timeout')
  assert.ok(Date.now() - started < 2_000, 'the deadline is the ceiling, not a suggestion')
})
