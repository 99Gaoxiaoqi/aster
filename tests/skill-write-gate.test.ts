/**
 * @kind regression
 *
 * Skill writes share the conversation's one run. Before this, they started while a reply was running
 * (two answers in one transcript), owned a private AbortController (Stop could not reach them), and
 * published their status globally (a stopped write could flip the panel back to error). These two
 * rules are the gate.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { canStartSkillWrite, exclusiveWorkConflict, skillWriteIsCurrent } from '../src/agent/skill-write-gate'

test('a skill write is refused while a reply is running or starting', () => {
  assert.equal(canStartSkillWrite('running'), false)
  assert.equal(canStartSkillWrite('starting'), false)
})

test('a skill write may start when the agent is idle or showing an error', () => {
  assert.equal(canStartSkillWrite('idle'), true)
  assert.equal(canStartSkillWrite('error'), true)
})

test('only the current generation may publish a skill result', () => {
  assert.equal(skillWriteIsCurrent('7', '7'), true)
  assert.equal(skillWriteIsCurrent('7', '8'), false, 'Stop bumped the generation; the old write is stale')
})

test('#236 skill actions are refused during a run; switch-chat is open unless another action is busy', () => {
  for (const action of ['skill-write', 'skill-edit', 'skill-undo'] as const) {
    assert.equal(exclusiveWorkConflict('running', action), expectedConflict(action))
    assert.equal(exclusiveWorkConflict('starting', action), expectedConflict(action))
    assert.equal(exclusiveWorkConflict('idle', action), null)
    assert.equal(exclusiveWorkConflict('error', action), null)
  }
  for (const status of ['starting', 'running', 'idle', 'error'] as const) {
    assert.equal(exclusiveWorkConflict(status, 'switch-chat'), null, `switch-chat while ${status} and not busy`)
  }
  assert.equal(exclusiveWorkConflict('running', 'switch-chat', { busy: true }), expectedConflict('switch-chat'))
})

const expectedConflict = (action: 'skill-write' | 'skill-edit' | 'skill-undo' | 'switch-chat'): string =>
  action === 'switch-chat'
    ? 'Stop the current run before switching chats.'
    : action === 'skill-edit'
      ? 'Stop the current reply before editing a skill.'
      : action === 'skill-undo'
        ? 'Stop the current reply before undoing a skill.'
        : 'Stop the current reply before writing a skill.'

test('an idle status does not open the gate during a stop wait or another exclusive action', () => {
  assert.equal(
    exclusiveWorkConflict('idle', 'skill-edit', { stopping: true }),
    'Stop the current reply before editing a skill.'
  )
  assert.equal(
    exclusiveWorkConflict('idle', 'switch-chat', { busy: true }),
    'Stop the current run before switching chats.'
  )
  assert.equal(exclusiveWorkConflict('idle', 'skill-write', { stopping: false, busy: false }), null)
})
