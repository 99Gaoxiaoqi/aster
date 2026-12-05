/**
 * @kind regression
 *
 * The text a skill writer reads. Long conversations used to keep only their first 16,000 characters,
 * which is where the setup is and not where the requirement and the corrections are. The middle may
 * go; the ends may not, and the omission must be visible in the text.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { SKILL_CONTEXT_HEAD, SKILL_CONTEXT_TAIL, clipMiddle, conversationForSkill } from '../src/agent/skill-context'
import type { AgentMessage } from '../src/shared/types'

test('a short conversation is unchanged', () => {
  assert.equal(clipMiddle('short'), 'short')
})

test('a long conversation keeps its opening and its ending, and says what it dropped', () => {
  const head = 'HEAD-' + 'a'.repeat(245)
  const tail = 'b'.repeat(245) + '-TAIL'
  const middle = 'c'.repeat(5_000)
  const text = head + middle + tail
  const clipped = clipMiddle(text, 250, 250)
  assert.ok(clipped.startsWith(head), 'the goal at the start survives')
  assert.ok(clipped.endsWith(tail), 'the correction at the end survives')
  assert.match(clipped, /中间省略 \d+ 字符/, 'the omission is stated, not silent')
  assert.equal(clipped.includes('c'), false)
})

test('the default budget is the same total the old cut used', () => {
  assert.equal(SKILL_CONTEXT_HEAD + SKILL_CONTEXT_TAIL, 16_000)
})

test('only user and assistant prose is handed to the writer; on-screen cards cost no budget', () => {
  const messages: AgentMessage[] = [
    { id: 'u1', role: 'user', text: 'open the report', startedAt: 1 },
    { id: 'a1', role: 'assistant', text: '', kind: 'engine-switch', status: 'done', startedAt: 2 },
    { id: 'a2', role: 'assistant', text: 'Done.', status: 'done', startedAt: 3 },
    { id: 't1', role: 'tool', text: '', toolName: 'read_tab', startedAt: 4 }
  ]
  assert.equal(conversationForSkill(messages), 'USER: open the report\nASSISTANT: Done.')
})
