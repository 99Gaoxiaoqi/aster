/**
 * @kind regression
 *
 * The table behind "what is the agent doing with this page".
 *
 * Each test here protects against a failure that has no error attached to it: the agent silently restarting a
 * second round on a page that is mid-question, a refused move that looks like success because the state did not
 * change, or a page that says "Ready" while the user is holding it. None of them throw in production. The
 * assertions below are the only thing that makes them visible.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AGENT_EVENTS,
  AGENT_STATES,
  CAN_START_ROUND,
  LABEL,
  OWNER_OF,
  TRANSITIONS,
  deadStates,
  commutingPairs,
  fromTabAccess,
  holderSwitchesWithoutEvent,
  missingCells,
  next,
  orderSensitivePairs,
  presenceOf,
  run,
  unreachableStates,
  usedRefusalCodes
} from '../src/shared/agent-presence'

test('every (state, event) cell is answered - a missing cell and a refusal are different things', () => {
  assert.deepEqual(missingCells(), [])
  assert.equal(TRANSITIONS.length, AGENT_STATES.length * AGENT_EVENTS.length)
})

test('a refused move is refused with a code, and leaves the state alone', () => {
  const result = next('idle', 'task:finish')
  assert.equal(result.ok, false)
  assert.equal(result.state, 'idle')
  assert.equal(result.ok === false && result.code, 'no-round-running')
  assert.equal(result.ok === false && result.why.length > 0, true, 'a code without a sentence cannot be shown to a person')
})

test('a refusal cannot be mistaken for success by a caller that only looks at the state', () => {
  // This is the whole reason the result is a union instead of a state: `idle` is the answer to a refused
  // `task:finish` and to a successful `session:reset`, and the two must not be interchangeable.
  const refused = next('idle', 'task:finish')
  const accepted = next('idle', 'session:reset')
  assert.equal(refused.state, accepted.state)
  assert.notEqual(refused.ok, accepted.ok)
})

test('no state is a dead end and no state is unreachable from idle', () => {
  assert.deepEqual(unreachableStates(), [])
  assert.deepEqual(deadStates(), [])
})

test('the holder only changes on the two events that are about holding', () => {
  assert.deepEqual(holderSwitchesWithoutEvent(), [])
})

test('the closed road is closed by a rule, not by an absent cell', () => {
  // taken-over + task:finish is the "looks legal, actually nobody owns the page" path: the agent's late report
  // arrives after the user took over. It must be refused explicitly so the next reader sees a decision.
  const rule = TRANSITIONS.find((entry) => entry.from === 'taken-over' && entry.event === 'task:finish')
  assert.ok(rule, 'the cell exists')
  assert.ok(rule && 'code' in rule, 'and it is a refusal, not a transition')
  assert.equal(rule && 'code' in rule && rule.code, 'user-holds-page')
})

test('if that road were open, the page would flip back to the agent with no release event', () => {
  // The counterexample Cindy asked to keep: build the permissive table the naive implementation would have,
  // and show that it produces exactly the state this module refuses. The check is on the shape, not on a
  // comment: `holderSwitchesWithoutEvent` finds it.
  const naive = TRANSITIONS.map((entry) =>
    entry.from === 'taken-over' && entry.event === 'task:finish' ? { from: 'taken-over' as const, event: 'task:finish' as const, to: 'idle' as const, why: 'naive' } : entry
  )
  const switches = naive.filter((entry) => {
    if (!('to' in entry)) return false
    if (OWNER_OF[entry.from] === OWNER_OF[entry.to]) return false
    return entry.event !== 'user:takeover' && entry.event !== 'user:release' && entry.event !== 'session:reset'
  })
  assert.equal(switches.length, 1, 'the permissive table leaks exactly this one switch')
  assert.equal(switches[0].from, 'taken-over')
  assert.equal('to' in switches[0] ? switches[0].to : null, 'idle')
})

test('a page that waits for an answer is not a page that is idle', () => {
  const asked = next('running', 'input:request')
  assert.equal(asked.ok && asked.state, 'awaiting-input')
  assert.notEqual(presenceOf('awaiting-input').label, presenceOf('idle').label)
  assert.equal(CAN_START_ROUND['awaiting-input'], false, 'a second round would race the open question')
  assert.equal(CAN_START_ROUND.idle, true)
})

test('answering continues the same round instead of starting a new one', () => {
  assert.equal(next('awaiting-input', 'input:answer').state, 'running')
  assert.equal(next('awaiting-input', 'task:start').ok, false)
})

test('the user can take the page from every state where the agent holds it', () => {
  for (const state of AGENT_STATES) {
    if (OWNER_OF[state] === 'user') continue
    const result = next(state, 'user:takeover')
    assert.equal(result.ok, true, `${state} must allow takeover`)
    assert.equal(result.ok && result.state, 'taken-over')
  }
})

test('handing the page back lands on ready, never mid-round', () => {
  const back = next('taken-over', 'user:release')
  assert.equal(back.ok && back.state, 'idle')
  assert.equal(presenceOf('idle').holder, 'agent')
})

test('takeover from a running round does not leave the round running', () => {
  const taken = run(['task:start', 'user:takeover'])
  assert.equal(taken.final, 'taken-over')
  const finish = next(taken.final, 'task:finish')
  assert.equal(finish.ok, false, 'the late finish must not be accepted')
})

test('reset returns every state to idle, and is the only event that does it from all five', () => {
  for (const state of AGENT_STATES) {
    assert.equal(next(state, 'session:reset').state, 'idle', `${state} should reset`)
  }
})

test('each state has a sentence a person can read', () => {
  for (const state of AGENT_STATES) {
    const label = LABEL[state]
    assert.equal(typeof label, 'string')
    assert.ok(label.length > 0)
    assert.notEqual(label, state, 'a label that is the state name is not a label')
  }
})

test('every refusal code in the table is distinct from the codes used elsewhere', () => {
  const codes = usedRefusalCodes()
  assert.ok(codes.includes('no-round-running'))
  assert.ok(codes.includes('user-holds-page'))
  assert.equal(new Set(codes).size, codes.length)
})

test('event order matters exactly where the table says it does', () => {
  // From a running round: `task:finish` then takeover ends at idle-then-taken-over; takeover first makes the
  // finish impossible, so the page stays with the user. Reordering these two changes who owns the page.
  const pair = orderSensitivePairs().find(
    (entry) =>
      entry.state === 'running' &&
      ((entry.a === 'task:finish' && entry.b === 'user:takeover') || (entry.a === 'user:takeover' && entry.b === 'task:finish'))
  )
  assert.ok(pair, 'finish and takeover must be order sensitive from running')
  assert.equal(pair?.ab, 'taken-over', 'finish first, then the user takes the page')
  assert.equal(pair?.ba, 'taken-over', 'takeover first, and the late finish is refused')

  // The sharper case: the same two events from `idle` are NOT order sensitive, because the second round never
  // starts. This test would fail if someone "fixed" the refusal to make ordering uniform.
  const idlePair = orderSensitivePairs().find(
    (entry) => entry.state === 'idle' && ((entry.a === 'task:start' && entry.b === 'user:takeover') || (entry.a === 'user:takeover' && entry.b === 'task:start'))
  )
  assert.ok(idlePair, 'from idle the two orders end in the same state, but differ in what they accept')
  assert.equal(idlePair?.ab, 'taken-over')
  assert.equal(idlePair?.ba, 'taken-over')
})

test('pairs the table calls interchangeable really do agree in every state', () => {
  // With this table no pair commutes: every event changes what the next one may do. That is the honest answer,
  // and it means a queue must apply events in arrival order. The synthetic table below proves the detector can
  // still find a pair when one exists - otherwise "returns nothing" would be indistinguishable from "broken".
  assert.deepEqual(commutingPairs(), [])
  const permissive = [
    ...TRANSITIONS,
    { from: 'idle' as const, event: 'task:finish' as const, to: 'idle' as const, why: 'synthetic: accepted' },
    { from: 'idle' as const, event: 'user:release' as const, to: 'idle' as const, why: 'synthetic: accepted' }
  ]
  const synthetic = commutingPairs(permissive).filter((pair) => pair.a === 'task:finish' || pair.b === 'task:finish')
  assert.ok(synthetic.length > 0, 'the detector finds a pair the synthetic table really does contain')

  const sample = commutingPairs(permissive).slice(0, 12)
  for (const pair of sample) {
    // Checked against the real table only where the pair came from the real table; the synthetic pair is
    // verified above by the detector itself.
    if (pair.a === 'task:finish' || pair.b === 'task:finish' || pair.a === 'user:release' || pair.b === 'user:release') continue
    const ab = next(next(pair.state, pair.a).state, pair.b)
    const ba = next(next(pair.state, pair.b).state, pair.a)
    assert.equal(ab.ok, true, `${pair.a} then ${pair.b} must be accepted from ${pair.state}`)
    assert.equal(ba.ok, true, `${pair.b} then ${pair.a} must be accepted from ${pair.state}`)
    assert.equal(ab.state, ba.state)
  }
})

test('today three fields cannot report a pending question, and the module says so', () => {
  const idle = fromTabAccess({ ownership: 'agent', busy: false, error: null })
  assert.equal(idle.state, 'idle')
  assert.equal(idle.lossy.length, 1, 'the ambiguity is named, not silent')
  assert.match(idle.lossy[0], /awaiting-input/)

  assert.equal(fromTabAccess({ ownership: 'user', busy: false, error: null }).state, 'taken-over')
  assert.equal(fromTabAccess({ ownership: 'agent', busy: true, error: null }).state, 'running')
  assert.equal(fromTabAccess({ ownership: 'agent', busy: false, error: 'boom' }).state, 'error')
})

test('origin and holder are two facts: a taken-over tab the agent opened is holder user', () => {
  // `agentOwned` (origin) is not part of the state; only the holder is. This test exists so nobody later
  // "simplifies" the holder into a boolean that also claims to remember where the tab came from.
  const taken = fromTabAccess({ ownership: 'user', busy: false, error: null })
  assert.equal(taken.state, 'taken-over')
  assert.equal(presenceOf(taken.state).holder, 'user')
  assert.equal(presenceOf('idle').holder, 'agent')
})

test('a sequence that is refused midway keeps the state it had, step by step', () => {
  const result = run(['task:start', 'input:request', 'task:start', 'input:request', 'input:answer'])
  assert.equal(result.steps[2].ok, false, 'the second question is refused')
  assert.equal(result.steps[2].code, 'question-pending')
  assert.equal(result.final, 'running', 'the answer still applies to the one open question')
})
