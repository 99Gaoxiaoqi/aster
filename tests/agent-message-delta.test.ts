/**
 * @kind regression
 *
 * Streaming `message_update` events used to flush a full `AgentState` snapshot: the agent cloned the
 * whole transcript, main relayed it, and every window parsed it again. This file pins the incremental
 * path that replaces it:
 *
 *   1. A streaming flush carries exactly one message and its byte size does not grow with history.
 *   2. The delta shares the snapshot revision counter; main never lets a late delta move the
 *      counter backwards, and the renderer drops a late delta after Stop.
 *   3. Applying a delta replaces or appends only the target message; other message objects keep their
 *      identity so the transcript memo skips them.
 *   4. Structural events still emit full snapshots, and a mixed stream ends with the same transcript
 *      as the snapshot-only path.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import { AgentHost } from '../src/main/agent-host'
import type { AgentBrowser } from '../src/main/browser-router'
import type { Interaction } from '../src/main/interaction/session'
import type { SettingsStore } from '../src/main/settings-store'
import { AsterPiEventMapper } from '../src/agent/pi/events'
import { emitStreamingDelta, messageDeltaEvent } from '../src/agent/stream-emit'
import { applyAgentMessageDelta } from '../src/renderer/src/agent-delta'
import { useShell } from '../src/renderer/src/store'
import type { AgentMessage, AgentMessageDelta, AgentState } from '../src/shared/types'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8')

const row = (id: string, role: AgentMessage['role'], text: string): AgentMessage => ({
  id,
  role,
  text,
  startedAt: 1,
  ...(role === 'assistant' ? { status: 'done' as const } : {})
})

const stateOf = (messages: AgentMessage[], revision = 10, chatId = 'chat-1'): AgentState => ({
  status: 'running',
  revision,
  configured: true,
  providerLabel: 'test',
  model: 'test',
  chatId,
  messages
})

const assistantPartial = () => ({ role: 'assistant', content: [], stopReason: 'pending' })
const assistantFinal = (text: string) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  stopReason: 'stop'
})

test('a streaming delta carries one message and its size does not grow with transcript length', () => {
  const build = (history: number): { deltaBytes: number; snapshotBytes: number; event: ReturnType<typeof messageDeltaEvent> } => {
    const rows: AgentMessage[] = []
    for (let index = 0; index < history; index += 1) rows.push(row(`old-${index}`, index % 2 === 0 ? 'user' : 'assistant', `history ${index}`))
    let nextId = 0
    const mapper = new AsterPiEventMapper({ rows, newId: () => `new-${++nextId}`, now: () => 100 })
    mapper.apply({ type: 'agent_start' } as AgentSessionEvent)
    mapper.apply({ type: 'message_start', message: assistantPartial() } as unknown as AgentSessionEvent)
    mapper.apply({
      type: 'message_update',
      message: assistantPartial(),
      assistantMessageEvent: { type: 'text_delta', delta: 'streaming text' }
    } as unknown as AgentSessionEvent)
    const streaming = mapper.streamingRow()
    assert.ok(streaming !== undefined)
    const event = messageDeltaEvent('chat-1', streaming, 42)
    const snapshot = {
      type: 'event',
      event: {
        type: 'agent',
        state: {
          status: 'running',
          revision: 42,
          configured: true,
          providerLabel: 'test',
          model: 'test',
          messages: structuredClone(mapper.rows)
        }
      }
    }
    return { deltaBytes: JSON.stringify(event).length, snapshotBytes: JSON.stringify(snapshot).length, event }
  }

  const small = build(2)
  const large = build(200)
  assert.equal(small.event.type, 'event')
  if (small.event.type !== 'event') return
  assert.equal(small.event.event.type, 'agentMessage')
  assert.deepEqual(Object.keys(small.event.event).sort(), ['chatId', 'message', 'revision', 'type'])
  assert.equal(small.deltaBytes, large.deltaBytes, 'delta bytes must not depend on how long the transcript is')
  assert.ok(large.snapshotBytes > large.deltaBytes * 10, 'the legacy full snapshot grows with every historical row')
  assert.ok(large.snapshotBytes > small.snapshotBytes * 5, 'the contrast is linear history growth, not a constant')
})

test('emitStreamingDelta reads only the streaming row and respects the foreground guard at flush time', () => {
  const mapper = new AsterPiEventMapper({ rows: [], newId: () => 'm1', now: () => 1 })
  mapper.apply({ type: 'agent_start' } as AgentSessionEvent)
  assert.equal(emitStreamingDelta('chat-1', mapper, () => true, () => 1, () => undefined), false, 'no streaming row yet')

  mapper.apply({ type: 'message_start', message: assistantPartial() } as unknown as AgentSessionEvent)
  mapper.apply({
    type: 'message_update',
    message: assistantPartial(),
    assistantMessageEvent: { type: 'text_delta', delta: 'abc' }
  } as unknown as AgentSessionEvent)
  const posted: unknown[] = []
  let revision = 10
  assert.equal(
    emitStreamingDelta('chat-1', mapper, () => true, () => ++revision, (message) => posted.push(message)),
    true
  )
  assert.equal(posted.length, 1)
  assert.equal(revision, 11)
  assert.equal((posted[0] as { event?: { message?: { text?: string } } }).event?.message?.text, 'abc')

  assert.equal(
    emitStreamingDelta('chat-1', mapper, () => false, () => ++revision, (message) => posted.push(message)),
    false,
    'a flush that lands after leaving the foreground must not post'
  )
  assert.equal(posted.length, 1)
  assert.equal(revision, 11)
})

const page = {
  isDestroyed: () => false,
  getURL: () => 'https://example.test/',
  getTitle: () => 'fixture',
  executeJavaScriptInIsolatedWorld: async () => ({}),
  debugger: {
    isAttached: () => false,
    attach: () => undefined,
    detach: () => undefined,
    sendCommand: async () => ({}),
    on: () => undefined,
    removeListener: () => undefined
  }
}
const tab = { id: 1, title: 'Fixture', url: 'https://example.test/' }
const browser = {
  currentProfileId: () => 'test-profile',
  activeTab: () => tab,
  listTabs: () => [tab],
  privateTab: () => false,
  accessibleToAgent: () => true,
  accessibleToCaller: () => true,
  ownsTab: () => true,
  webContentsOf: () => page
} as unknown as AgentBrowser

const receive = (host: AgentHost, message: unknown): void => {
  ;(host as unknown as { receive(value: unknown): void }).receive(message)
}

const fullState = (status: 'idle' | 'running', revision: number) => ({
  type: 'event',
  event: {
    type: 'agent',
    state: { status, revision, configured: true, providerLabel: 'test', model: 'test', messages: [] }
  }
})

const deltaEvent = (revision: number, text: string, chatId = 'chat-1') => ({
  type: 'event',
  event: {
    type: 'agentMessage',
    chatId,
    revision,
    message: { id: 'm1', role: 'assistant', text, status: 'running', startedAt: 1 }
  }
})

test('main relays deltas, never lets a late one move the shared revision backwards', () => {
  const relayed: unknown[] = []
  const host = new AgentHost(browser, {} as SettingsStore, (event) => relayed.push(event), null, {} as Interaction)
  receive(host, fullState('running', 1))
  receive(host, deltaEvent(2, 'hello'))
  assert.deepEqual(relayed[1], deltaEvent(2, 'hello').event)
  assert.equal((host as unknown as { lastStateRevision: number }).lastStateRevision, 2)

  // Stop path: a newer idle snapshot wins. A late delta is still relayed like a late snapshot, but it
  // must not move the shared counter backwards, and the renderer guard drops it.
  receive(host, fullState('idle', 3))
  assert.equal((host as unknown as { lastStateRevision: number }).lastStateRevision, 3)
  const beforeLate = relayed.length
  receive(host, deltaEvent(2, 'late'))
  assert.equal(relayed.length, beforeLate + 1)
  assert.equal((host as unknown as { lastStateRevision: number }).lastStateRevision, 3)

  receive(host, fullState('running', 4))
  assert.equal((host as unknown as { lastStateRevision: number }).lastStateRevision, 4)
})

test('renderer applies a delta to one message and keeps every other message object identity', () => {
  const a = row('a', 'user', 'first')
  const b = row('b', 'assistant', 'second')
  const c = row('c', 'assistant', 'third')
  const before = stateOf([a, b, c], 10)
  const nextB = row('b', 'assistant', 'second, streaming')
  const delta: AgentMessageDelta = { chatId: 'chat-1', message: nextB, revision: 11 }

  const next = applyAgentMessageDelta(before, delta)
  assert.ok(next !== null)
  assert.notEqual(next, before)
  assert.equal(next.revision, 11)
  assert.notEqual(next.messages, before.messages)
  assert.equal(next.messages.length, 3)
  assert.equal(next.messages[0], a, 'untouched earlier message keeps its object identity')
  assert.equal(next.messages[2], c, 'untouched later message keeps its object identity')
  assert.equal(next.messages[1], nextB)
  assert.equal(before.messages[1], b, 'the previous state is not mutated')

  const appended = applyAgentMessageDelta(next, {
    chatId: 'chat-1',
    message: row('d', 'assistant', 'new row'),
    revision: 12
  })
  assert.ok(appended !== null)
  assert.equal(appended.messages.length, 4)
  assert.equal(appended.messages[0], a)
  assert.equal(appended.messages[1], nextB)
  assert.equal(appended.messages[2], c)
  assert.equal(appended.messages[3].id, 'd')
})

test('stale deltas and deltas for another chat are rejected', () => {
  const messages = [row('a', 'assistant', 'final text')]
  const current = stateOf(messages, 20)
  const late: AgentMessageDelta = { chatId: 'chat-1', message: row('a', 'assistant', 'late text'), revision: 19 }
  assert.equal(applyAgentMessageDelta(current, late), null)
  assert.equal(applyAgentMessageDelta(current, { ...late, revision: 20 }), null, 'the same revision is not newer')
  assert.equal(applyAgentMessageDelta(current, { ...late, revision: 21, chatId: 'chat-other' }), null)
  const valid = applyAgentMessageDelta(current, { ...late, revision: 21, message: row('x', 'assistant', 'brand new row') })
  assert.ok(valid !== null)
  assert.equal(valid.messages.length, 2)
  assert.equal(valid.messages[0], messages[0], 'existing row keeps its identity when a new row is appended')
  assert.equal(valid.messages[1].id, 'x')
})

test('store rejects a late delta after Stop and otherwise keeps the state object shape', () => {
  const a = row('a', 'user', 'ask')
  const b = row('b', 'assistant', 'ok')
  const running = stateOf([a, b], 30)
  useShell.setState({ agent: running })
  useShell.getState().setAgentMessage({
    chatId: 'chat-1',
    revision: 31,
    message: row('b', 'assistant', 'ok, still typing')
  })
  const afterDelta = useShell.getState().agent
  assert.equal(afterDelta.revision, 31)
  assert.equal(afterDelta.messages[0], a)
  assert.equal(afterDelta.messages[1].text, 'ok, still typing')

  const stopped: AgentState = { ...afterDelta, status: 'idle', runStopReason: 'user', revision: 32 }
  useShell.setState({ agent: stopped })
  useShell.getState().setAgentMessage({
    chatId: 'chat-1',
    revision: 31,
    message: row('b', 'assistant', 'late delta')
  })
  assert.equal(useShell.getState().agent, stopped, 'a late delta after Stop must not replace the newer state')
})

test('structural events still emit full snapshots, and a mixed stream ends equal to the snapshot path', () => {
  let nextId = 0
  const mapper = new AsterPiEventMapper({ rows: [], newId: () => `row-${++nextId}`, now: () => 5 })
  let revision = 0
  let state: AgentState = { ...stateOf([], 0, 'chat-sim'), status: 'idle' }
  const kinds: string[] = []
  let deltas = 0
  let snapshots = 0

  const emitFull = (): void => {
    revision += 1
    snapshots += 1
    kinds.push('agent')
    state = { ...state, status: mapper.status, revision, messages: structuredClone(mapper.rows) }
  }
  const emitDelta = (): void => {
    const streaming = mapper.streamingRow()
    if (streaming === undefined) {
      emitFull()
      return
    }
    revision += 1
    deltas += 1
    kinds.push('agentMessage')
    const wire = messageDeltaEvent('chat-sim', streaming, revision)
    if (wire.type !== 'event' || wire.event.type !== 'agentMessage') return
    const applied = applyAgentMessageDelta(state, wire.event)
    if (applied !== null) state = applied
  }
  const route = (event: { type?: string }): void => {
    if (event.type === 'message_update') emitDelta()
    else emitFull()
  }

  mapper.beginPrompt({ text: 'question' })
  mapper.apply({ type: 'agent_start' } as AgentSessionEvent)
  route({ type: 'agent_start' })
  mapper.apply({ type: 'message_start', message: assistantPartial() } as unknown as AgentSessionEvent)
  route({ type: 'message_start' })
  const userRow = state.messages[0]
  let firstId: string | undefined
  for (const piece of ['Hel', 'lo']) {
    const update = {
      type: 'message_update',
      message: assistantPartial(),
      assistantMessageEvent: { type: 'text_delta', delta: piece }
    } as unknown as AgentSessionEvent
    mapper.apply(update)
    firstId ??= mapper.streamingRow()?.id
    route(update)
    assert.equal(state.messages[0], userRow, 'streaming deltas keep the renderer copy of the earlier user row')
  }
  assert.ok(firstId !== undefined, 'the first text delta creates the assistant row lazily')
  assert.equal(mapper.rowById(firstId)?.text, 'Hello')
  assert.equal(state.messages.find((message) => message.id === firstId)?.text, 'Hello')

  mapper.apply({ type: 'message_end', message: assistantFinal('Hello') } as unknown as AgentSessionEvent)
  route({ type: 'message_end' })
  mapper.apply({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'read_page', args: { url: 'x' } } as unknown as AgentSessionEvent)
  route({ type: 'tool_execution_start' })
  mapper.apply({ type: 'tool_execution_end', toolCallId: 't1', result: { details: { ok: true } }, isError: false } as unknown as AgentSessionEvent)
  route({ type: 'tool_execution_end' })
  mapper.apply({ type: 'message_start', message: assistantPartial() } as unknown as AgentSessionEvent)
  route({ type: 'message_start' })
  const secondUpdate = {
    type: 'message_update',
    message: assistantPartial(),
    assistantMessageEvent: { type: 'text_delta', delta: 'Done' }
  } as unknown as AgentSessionEvent
  mapper.apply(secondUpdate)
  route(secondUpdate)
  mapper.apply({ type: 'message_end', message: assistantFinal('Done') } as unknown as AgentSessionEvent)
  route({ type: 'message_end' })
  mapper.apply({ type: 'agent_end' } as AgentSessionEvent)
  route({ type: 'agent_end' })
  mapper.apply({ type: 'agent_settled', aborted: false } as unknown as AgentSessionEvent)
  route({ type: 'agent_settled' })

  assert.ok(snapshots >= 8, 'every structural event went through a full snapshot')
  assert.equal(deltas, 3, 'only message_update events used the incremental path')
  assert.deepEqual(state.messages, mapper.rows)
  assert.equal(state.status, 'idle')
  assert.equal(state.revision, revision)
  assert.deepEqual(
    state.messages.map((message) => [message.id, message.role, message.text, message.status]),
    [
      ['row-1', 'user', 'question', undefined],
      ['row-2', 'assistant', 'Hello', 'done'],
      ['row-3', 'tool', '', 'done'],
      ['row-4', 'assistant', 'Done', 'done']
    ]
  )
})

test('the process entry routes message_update through the delta emitter and everything else through emitState', () => {
  const index = read('src/agent/index.ts')
  const line = index
    .split('\n')
    .find((entry) => entry.includes('emitStreamEvent(event,'))
  assert.ok(line !== undefined)
  assert.match(line, /event\.type === 'message_update'/)
  assert.match(line, /emitStreamingDelta\(/)
  assert.match(line, /: emitState\)/)

  const stream = read('src/agent/stream-emit.ts')
  const emit = stream.slice(stream.indexOf('export const emitStreamingDelta'))
  assert.doesNotMatch(emit, /session\.transcript|structuredClone\(.*rows|currentState\(/)
  assert.match(emit, /source\.streamingRow\(\)/)

  const app = read('src/renderer/src/App.tsx')
  assert.match(app, /event\.type === 'agentMessage'\) setAgentMessage\(event\)/)
  const store = read('src/renderer/src/store.ts')
  assert.match(store, /setAgentMessage: \(delta\) =>/)
})
