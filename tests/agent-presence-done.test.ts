/**
 * @kind regression
 *
 * The `done` state: a round that finished and whose result nobody has looked at yet.
 *
 * This file extends the table that `tests/agent-presence.test.ts` already covers. It is separate on
 * purpose - that file is shared with four other lanes and its assertions describe the machine as it was;
 * these describe the sixth state and its one way out.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AGENT_EVENTS,
  AGENT_STATES,
  LABEL,
  TRANSITIONS,
  missingCells,
  next,
  presenceOf
} from '../src/shared/agent-presence.js'

// The table is total: six states by nine events. Injection: add `done` to AGENT_STATES without its rows
// => missingCells() lists nine cells and the length assertion fails.
test('the table is still total after adding done', () => {
  assert.deepEqual(missingCells(), [])
  assert.equal(TRANSITIONS.length, AGENT_STATES.length * AGENT_EVENTS.length)
  // Counts are derived, not pinned: a literal here turns every new state into a red in a file about done.
  // The floor still catches a table that lost rows to a bad merge.
  assert.ok(AGENT_STATES.length >= 6, 'the six states done shipped with are still here')
  assert.ok(AGENT_EVENTS.length >= 9, 'the nine events done shipped with are still here')
})

// The whole point: a finished round is not "Ready" any more.
// Injection: change the running/task:finish row back to `to: 'idle'` => this test reports idle.
test('a finished round lands in done, not idle', () => {
  const result = next('running', 'task:finish')
  assert.equal(result.ok, true)
  assert.equal(result.state, 'done')
  assert.equal(presenceOf('done').label, LABEL.done)
  assert.match(LABEL.done, /unread/i, 'the label has to say the result is still unread')
})

// One way out, and it is the person: looking at the page.
// Injection: change done/user:seen to a refusal, or add another `to: 'idle'` row for done => the
// set of exits below changes and the deepEqual fails.
test('looking at a finished tab clears it; nothing else does', () => {
  const seen = next('done', 'user:seen')
  assert.equal(seen.ok, true)
  assert.equal(seen.state, 'idle')

  // The other events either refuse or move somewhere that is not idle-by-stealth.
  for (const event of ['task:finish', 'task:fail', 'input:request', 'input:answer'] as const) {
    const result = next('done', event)
    assert.equal(result.ok, false, `${event} must not quietly clear an unread result`)
    assert.equal(result.state, 'done')
  }
  // A new round supersedes the old result rather than "reading" it.
  assert.equal(next('done', 'task:start').state, 'running')
  // Taking the page is a handover, not a read.
  assert.equal(next('done', 'user:takeover').state, 'taken-over')
})

// `done` is a page the agent still holds: the result is the agent's work, and the holder only changes when
// the person takes over. Injection: set OWNER_OF.done = 'user' => presenceOf('done').holder fails.
test('done belongs to the agent until the person takes the page', () => {
  assert.equal(presenceOf('done').holder, 'agent')
  assert.equal(presenceOf('done').canStartRound, true, 'an unread result does not block new work')
})

// A refusal from `done` must name itself. Injection: give the refusals a shared sentence => the codes
// below stop being distinct.
test('refusals from done carry their own codes', () => {
  const finish = next('done', 'task:finish')
  const answer = next('done', 'input:answer')
  assert.equal(finish.ok, false)
  assert.equal(answer.ok, false)
  assert.equal(finish.ok === false && finish.code, 'no-round-running')
  assert.equal(answer.ok === false && answer.code, 'nothing-asked')
})

// Every state must still answer `user:seen` - a new event cannot have gaps either.
test('every state answers user:seen', () => {
  for (const state of AGENT_STATES) {
    const result = next(state, 'user:seen')
    assert.ok(result.ok || result.code.length > 0, `${state} must answer user:seen`)
  }
  // Only `done` changes: the others are no-ops, and a no-op that reported a different state would be a
  // second, undocumented way to clear the flag.
  for (const state of AGENT_STATES) {
    if (state === 'done') continue
    assert.equal(next(state, 'user:seen').state, state)
  }
})
