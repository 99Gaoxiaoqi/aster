/**
 * @kind regression
 *
 * What "try it" reads back from a skill write, and when a run needs the composer's card. Both rules are
 * applied on three surfaces at once; a wrong answer here saves a skill and never runs it, or promises a
 * run that lacks the fields it needs.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { needsRunCard, saveOutcome } from '../src/shared/skill-offer.js'
import type { AgentState, AgentMessage } from '../src/shared/types.js'

const message = (patch: Partial<AgentMessage>): AgentMessage => ({
  id: 'm',
  role: 'assistant',
  text: '',
  startedAt: 0,
  ...patch
})

const state = (last: AgentMessage | undefined): AgentState => ({
  status: 'idle',
  configured: true,
  providerLabel: '',
  model: '',
  messages: last === undefined ? [] : [last]
})

test('a saved card reports the folder, which is what a run names', () => {
  const card = message({ kind: 'skill-saved', result: { name: 'daily-digest' } })
  assert.deepEqual(saveOutcome(state(card)), { kind: 'saved', name: 'daily-digest' })
})

test('the writer’s one question is a question, not a save: nothing may run yet', () => {
  const card = message({ kind: 'skill-question', result: { question: 'Which?', suggested: '' } })
  assert.deepEqual(saveOutcome(state(card)), { kind: 'question' })
})

test('an ordinary reply, or no transcript, is nothing to run', () => {
  assert.deepEqual(saveOutcome(null), { kind: 'nothing' })
  const reply = message({ text: 'done' })
  assert.deepEqual(saveOutcome(state(reply)), { kind: 'nothing' })
})

test('a saved card without a usable folder is nothing: a run needs a name', () => {
  const card = message({ kind: 'skill-saved', result: { content: 'x' } })
  assert.deepEqual(saveOutcome(state(card)), { kind: 'nothing' })
})

test('a skill with a required field opens the card; optional fields do not stop a direct run', () => {
  assert.equal(needsRunCard(undefined), true)
  assert.equal(needsRunCard({ inputs: [] }), false)
  assert.equal(needsRunCard({ inputs: [{ name: 'q' }] }), false)
  assert.equal(needsRunCard({ inputs: [{ name: 'q', required: true }] }), true)
  assert.equal(needsRunCard({ inputs: [{ name: 'a' }, { name: 'b', required: true }] }), true)
})
