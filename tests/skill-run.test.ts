/**
 * @kind regression
 *
 * The run card's orderings. Two of them are the reason this is a reducer rather than component state:
 * an idle snapshot that arrives before the prompt starts the run must not end the card, and a stop
 * pressed during a run must end it as cancelled rather than as a finished run with no result.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { SkillInputSpec } from '../src/shared/skill-file'
import {
  missingRequiredInputs,
  openSkillRun,
  reduceSkillRun,
  runEnd,
  skillInputPairs,
  type RunEndAgent,
  type SkillRunState
} from '../src/shared/skill-run.js'

const inputs: SkillInputSpec[] = [
  { name: 'topic', label: 'Topic', required: true },
  { name: 'notes', type: 'multiline', default: 'nothing yet' }
]

const collecting = (): SkillRunState => openSkillRun({ name: 'Digest', description: 'Collect it', inputs })

test('a new card starts at the declared defaults, with the seed winning over a default', () => {
  const state = openSkillRun({ name: 'Digest', inputs }, { topic: 'AI' })
  assert.equal(state.phase, 'collecting')
  assert.deepEqual(state.values, { topic: 'AI', notes: 'nothing yet' })
})

test('a required field that is only spaces blocks the start', () => {
  let state = openSkillRun({ name: 'Digest', inputs })
  state = reduceSkillRun(state, { type: 'value', name: 'topic', value: '   ' })
  assert.deepEqual(missingRequiredInputs(inputs, state.values), ['topic'])
  assert.equal(reduceSkillRun(state, { type: 'start', startIndex: 4 }).phase, 'collecting')
  state = reduceSkillRun(state, { type: 'value', name: 'topic', value: 'AI' })
  const started = reduceSkillRun(state, { type: 'start', startIndex: 4 })
  assert.equal(started.phase, 'running')
  assert.equal(started.startIndex, 4)
})

test('an idle state before the run was ever seen running does not settle it', () => {
  const started = reduceSkillRun(
    reduceSkillRun(collecting(), { type: 'value', name: 'topic', value: 'AI' }),
    { type: 'start', startIndex: 0 }
  )
  assert.equal(reduceSkillRun(started, { type: 'settled', result: 'stale' }).phase, 'running')
  const running = reduceSkillRun(started, { type: 'running' })
  const done = reduceSkillRun(running, { type: 'settled', result: 'five items' })
  assert.equal(done.phase, 'done')
  assert.equal(done.result, 'five items')
})

test('a stop during the run ends as cancelled, and a late result does not overwrite that', () => {
  const running = reduceSkillRun(
    reduceSkillRun(reduceSkillRun(collecting(), { type: 'value', name: 'topic', value: 'AI' }), {
      type: 'start',
      startIndex: 0
    }),
    { type: 'running' }
  )
  const stopping = reduceSkillRun(running, { type: 'cancel' })
  assert.equal(stopping.phase, 'cancelling')
  const cancelled = reduceSkillRun(stopping, { type: 'stopped' })
  assert.equal(cancelled.phase, 'cancelled')
  assert.equal(reduceSkillRun(cancelled, { type: 'settled', result: 'late' }).phase, 'cancelled')
})

test('a refused start fails while collecting, and fields stay editable only before it starts', () => {
  const state = reduceSkillRun(collecting(), { type: 'failed', error: 'busy' })
  assert.equal(state.phase, 'failed')
  assert.equal(state.error, 'busy')
  // Once out of collecting, a stray keystroke from an unmounted field cannot change the run.
  assert.deepEqual(reduceSkillRun(state, { type: 'value', name: 'topic', value: 'x' }).values, state.values)
})

test('values for names the skill did not declare are ignored', () => {
  const state = reduceSkillRun(collecting(), { type: 'value', name: 'not-a-field', value: 'x' })
  assert.equal('not-a-field' in state.values, false)
})

test('stop from collecting does not turn the form into a cancelled run', () => {
  // The component closes a collecting card instead; the reducer refuses the event so a stray
  // stop cannot leave a card on screen that says a run happened.
  assert.equal(reduceSkillRun(collecting(), { type: 'cancel' }).phase, 'collecting')
  assert.equal(reduceSkillRun(collecting(), { type: 'stopped' }).phase, 'collecting')
})

test('the prompt block names fields by their label and leaves blanks out', () => {
  const pairs = skillInputPairs(inputs, { topic: 'AI', notes: '  ' })
  assert.deepEqual(pairs, [{ name: 'Topic', value: 'AI' }])
})

/** A card that was started and seen running: the state `runEnd` is asked about in every case below. */
const started = (): SkillRunState =>
  reduceSkillRun(
    reduceSkillRun(reduceSkillRun(collecting(), { type: 'value', name: 'topic', value: 'AI' }), {
      type: 'start',
      startIndex: 1
    }),
    { type: 'running' }
  )

const user = { id: 'u', role: 'user' as const, text: 'go', status: 'done' as const, startedAt: 1 }
const stoppedText = { id: 'a1', role: 'assistant' as const, text: 'tick 3 tick 4', status: 'stopped' as const, startedAt: 2 }
const finished = { id: 'a2', role: 'assistant' as const, text: 'five items', status: 'done' as const, startedAt: 3 }

const agent = (patch: Partial<RunEndAgent>): RunEndAgent => ({
  status: 'idle',
  messages: [user],
  ...patch
})

test('a deletion whose reason arrived first ends the card as stopped, with that reason', () => {
  const end = runEnd(started(), agent({ runStopReason: 'skill-removed', messages: [user, stoppedText] }))
  assert.deepEqual(end, { kind: 'stopped', reason: 'skill-removed' })
})

test('a deletion whose reason has not arrived yet says nothing, rather than "finished"', () => {
  // This is the A/D reading: the run was interrupted, the transcript holds half-written text marked
  // stopped, and the reason came in a second push. Settling here announced "done" with that text as the
  // result, which is what the window caught.
  const end = runEnd(started(), agent({ messages: [user, stoppedText] }))
  assert.deepEqual(end, { kind: 'wait' })
})

test('a finished reply settles the card with its text', () => {
  assert.deepEqual(runEnd(started(), agent({ messages: [user, finished] })), { kind: 'settled', text: 'five items' })
})

test('a run that was seen running and then failed is a failure, not a finished run with no result', () => {
  // #12: "not running" was read as "finished". The card announced 已完成 over a run whose error was visible
  // in the panel beside it.
  const end = runEnd(started(), agent({ status: 'error', error: 'gateway returned 502', messages: [user] }))
  assert.deepEqual(end, { kind: 'failed', error: 'gateway returned 502' })
})

test('a failure after the model already wrote its answer keeps that answer as the result', () => {
  // The text that exists is the card's content; saying "no result" would discard the one thing the run did
  // produce. The error is still on the panel, and `runEnd` is asked about the reply first on purpose.
  const end = runEnd(started(), agent({ status: 'error', error: 'tool failed', messages: [user, finished] }))
  assert.deepEqual(end, { kind: 'settled', text: 'five items' })
})

test('a failure the card never saw running is left to the panel, which already reported it', () => {
  const notSeen = reduceSkillRun(
    reduceSkillRun(openSkillRun({ name: 'Digest', inputs }), { type: 'value', name: 'topic', value: 'AI' }),
    { type: 'start', startIndex: 1 }
  )
  assert.deepEqual(runEnd(notSeen, agent({ status: 'error', error: 'no provider', messages: [user] })), { kind: 'wait' })
})

test('a run that ended with nothing said still settles, so the card can say there is no result', () => {
  assert.deepEqual(runEnd(started(), agent({ messages: [user] })), { kind: 'settled', text: '' })
})

test('a reason that arrives with a finished reply does not rewrite a completed run as stopped', () => {
  const end = runEnd(started(), agent({ runStopReason: 'skill-removed', messages: [user, finished] }))
  assert.deepEqual(end, { kind: 'settled', text: 'five items' })
})

test('a reason from the previous run does not end a card that never saw its own run', () => {
  // #13: `runStopReason` is the last run's until a new one starts, so a card whose own run has not been seen
  // going must not be ended by whatever the previous run left behind - the sentence would be about somebody
  // else's ending, and the card cannot tell.
  const notSeen = reduceSkillRun(
    reduceSkillRun(openSkillRun({ name: 'Digest', inputs }), { type: 'value', name: 'topic', value: 'AI' }),
    { type: 'start', startIndex: 1 }
  )
  assert.deepEqual(runEnd(notSeen, agent({ runStopReason: 'skill-removed', messages: [user] })), { kind: 'wait' })
  // A card that did see its own run keeps reading the reason - that is the A/D case working.
  assert.deepEqual(runEnd(started(), agent({ runStopReason: 'skill-removed', messages: [user, stoppedText] })), {
    kind: 'stopped',
    reason: 'skill-removed'
  })
})

test('stop pressed by the person ends as stopped with no reason, even with a reply in the transcript', () => {
  const cancelling = reduceSkillRun(started(), { type: 'cancel' })
  assert.deepEqual(runEnd(cancelling, agent({ messages: [user, stoppedText] })), {
    kind: 'stopped',
    reason: undefined
  })
})

test('a reply that landed just as the person pressed Stop settles as finished, not as stopped', () => {
  // `runEnd` asks about the reply before it asks about `cancelling`. That order is a decision: a run whose
  // answer is already on screen is not "stopped", and calling it stopped would hide the answer. Pinned here so
  // swapping the two steps turns this red instead of silently changing what the card says.
  const cancelling = reduceSkillRun(started(), { type: 'cancel' })
  assert.deepEqual(runEnd(cancelling, agent({ messages: [user, finished] })), { kind: 'settled', text: 'five items' })
})

test('a stop the person pressed arrives as a reason, like the two removal cases do', () => {
  // #11: this stop used to reach the renderer only as `error`, so the card had no reason to read and the
  // panel's head said "needs attention" about a run the person ended on purpose.
  const end = runEnd(started(), agent({ runStopReason: 'user', messages: [user, stoppedText] }))
  assert.deepEqual(end, { kind: 'stopped', reason: 'user' })
})

test('a run that is still going is waited on, whatever the transcript already holds', () => {
  assert.deepEqual(runEnd(started(), agent({ status: 'running', messages: [user, finished] })), { kind: 'wait' })
})

test('a card that is already finished is not re-decided', () => {
  const done = reduceSkillRun(started(), { type: 'settled', result: 'five items' })
  assert.deepEqual(runEnd(done, agent({ messages: [user, finished] })), { kind: 'wait' })
})
