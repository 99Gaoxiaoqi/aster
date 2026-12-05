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

import { canStartSkillWrite, skillWriteIsCurrent } from '../src/agent/skill-write-gate'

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
