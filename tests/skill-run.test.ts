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
  skillInputPairs,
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
