/**
 * @kind regression
 *
 * Branching a conversation. The one thing that must never happen is a branch whose wire history stops
 * in the middle of a turn: a reply that asked for a tool call, handed to a model without the tool result
 * or without the call, is a request the provider may reject - or worse, accept and re-answer from a
 * history that never happened.
 *
 * So these tests are about the pairing between the transcript and the wire history: a run with tools, a
 * screenshot's extra user entry, a divider that exists only on screen, and a stopped reply whose wire
 * entry was never written.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { branchCut, wireLengthThrough } from '../src/agent/chat-branch'
import type { StoredWireMessage } from '../src/agent/chat-store'
import type { AgentMessage } from '../src/shared/types'

const user = (id: string, text = 'question'): AgentMessage => ({ id, role: 'user', text, startedAt: 1 })
const assistant = (id: string, text = 'answer', status: AgentMessage['status'] = 'done'): AgentMessage => ({
  id,
  role: 'assistant',
  text,
  status,
  startedAt: 2
})
const tool = (id: string): AgentMessage => ({ id, role: 'tool', text: '', toolName: 'read_tab', startedAt: 3 })

const USER_WIRE: StoredWireMessage = { role: 'user', content: 'question' }
const ASSISTANT_WIRE: StoredWireMessage = { role: 'assistant', content: 'answer' }
const TOOL_CALL_WIRE: StoredWireMessage = {
  role: 'assistant',
  content: '',
  toolCalls: [{ id: 'c1', name: 'read_tab', arguments: '{}' }]
}
const TOOL_RESULT_WIRE: StoredWireMessage = { role: 'tool', toolCallId: 'c1', content: '{"ok":true}' }
const CAPTURE_NOTE_WIRE: StoredWireMessage = {
  role: 'user',
  content: 'screenshot shown to the user',
  images: [{ mediaType: 'image/png', data: 'AAAA' }]
}

test('a tool turn pairs the transcript with the wire entry each message produced', () => {
  const messages = [user('u1'), assistant('a1'), tool('t1'), assistant('a2')]
  const wire = [USER_WIRE, TOOL_CALL_WIRE, TOOL_RESULT_WIRE, ASSISTANT_WIRE]
  assert.equal(wireLengthThrough(messages, wire, 0), 1)
  assert.equal(wireLengthThrough(messages, wire, 1), 2, 'the call goes with the assistant message that asked for it')
  assert.equal(wireLengthThrough(messages, wire, 2), 3)
  assert.equal(wireLengthThrough(messages, wire, 3), 4)
})

test('a capture note belongs to the tool result, and travels with it', () => {
  const messages = [user('u1'), assistant('a1'), tool('t1'), assistant('a2')]
  const wire = [USER_WIRE, TOOL_CALL_WIRE, TOOL_RESULT_WIRE, CAPTURE_NOTE_WIRE, ASSISTANT_WIRE]
  assert.equal(wireLengthThrough(messages, wire, 2), 4, 'the image entry has no transcript message of its own')
  assert.equal(wireLengthThrough(messages, wire, 3), 5)
})

test('branching at a reply keeps exactly the turns up to it', () => {
  const messages = [user('u1'), assistant('a1'), tool('t1'), assistant('a2'), user('u2'), assistant('a3')]
  const wire = [USER_WIRE, TOOL_CALL_WIRE, TOOL_RESULT_WIRE, ASSISTANT_WIRE, USER_WIRE, ASSISTANT_WIRE]
  const cut = branchCut(messages, wire, 'a2')
  assert.deepEqual(cut?.messages.map((message) => message.id), ['u1', 'a1', 't1', 'a2'])
  assert.equal(cut?.wireHistory.length, 4)
  assert.equal(cut?.wireHistory.at(-1), ASSISTANT_WIRE)
})

test('a divider is not a point to branch from', () => {
  const divider: AgentMessage = {
    id: 'd1',
    role: 'assistant',
    text: '',
    kind: 'engine-switch',
    engineId: 'direct',
    status: 'done',
    startedAt: 4
  }
  const messages = [user('u1'), assistant('a1'), divider, user('u2'), assistant('a2')]
  const wire = [USER_WIRE, ASSISTANT_WIRE, USER_WIRE, ASSISTANT_WIRE]
  assert.equal(branchCut(messages, wire, 'd1'), null)
  assert.equal(branchCut(messages, wire, 'a2')?.wireHistory.length, 4, 'the divider costs no wire entry')
})

test('a stopped reply branches with what the model actually received', () => {
  const messages = [user('u1'), assistant('a1', 'half an answer', 'stopped')]
  const wire = [USER_WIRE]
  const cut = branchCut(messages, wire, 'a1')
  assert.deepEqual(cut?.messages.map((message) => message.id), ['u1', 'a1'])
  assert.equal(cut?.wireHistory.length, 1, 'no assistant entry was ever written for a stopped turn')
})

test('a message id that is not in this conversation is refused', () => {
  assert.equal(branchCut([user('u1')], [USER_WIRE], 'nope'), null)
  assert.equal(branchCut([], [], 'anything'), null)
})

test('a damaged wire history is clamped instead of being cut past its own end', () => {
  const messages = [user('u1'), assistant('a1')]
  const cut = branchCut(messages, [], 'a1')
  assert.deepEqual(cut?.wireHistory, [])
  assert.deepEqual(cut?.messages.map((message) => message.id), ['u1', 'a1'])
})

test('two tool calls in one turn pair each result with the call that produced it', () => {
  const messages = [user('u1'), assistant('a1'), tool('t1'), tool('t2'), assistant('a2')]
  const wire: StoredWireMessage[] = [
    USER_WIRE,
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: 'c1', name: 'read_tab', arguments: '{}' },
        { id: 'c2', name: 'list_tabs', arguments: '{}' }
      ]
    },
    { role: 'tool', toolCallId: 'c1', content: '{}' },
    { role: 'tool', toolCallId: 'c2', content: '{}' },
    ASSISTANT_WIRE
  ]
  assert.equal(wireLengthThrough(messages, wire, 1), 2, 'one assistant entry carries both calls')
  assert.equal(wireLengthThrough(messages, wire, 2), 3)
  assert.equal(wireLengthThrough(messages, wire, 3), 4)
  assert.equal(wireLengthThrough(messages, wire, 4), 5)
})

test('a stopped reply inside a tool round keeps the wire it actually reached', () => {
  const messages = [user('u1'), assistant('a1', '', 'stopped'), tool('t1'), assistant('a2', 'half', 'stopped')]
  const wire = [USER_WIRE, TOOL_CALL_WIRE]
  assert.equal(wireLengthThrough(messages, wire, 2), 2, 'the call was sent; its result never was')
  const cut = branchCut(messages, wire, 't1')
  assert.deepEqual(cut?.wireHistory, wire)
})

test('a missing assistant entry does not swallow the next user turn', () => {
  const messages = [user('u1'), assistant('a1'), user('u2'), assistant('a2')]
  const secondUser: StoredWireMessage = { role: 'user', content: 'second question' }
  const wire = [USER_WIRE, secondUser, ASSISTANT_WIRE]
  assert.equal(wireLengthThrough(messages, wire, 1), 1, 'a1 has no wire entry; the next question is not it')
  assert.equal(wireLengthThrough(messages, wire, 2), 2)
  assert.equal(branchCut(messages, wire, 'a1')?.wireHistory.length, 1)
})
