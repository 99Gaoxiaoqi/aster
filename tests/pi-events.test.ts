/**
 * The pi event mapper is the single translation layer between AgentSession events and Aster rows.
 * These tests drive every event family that matters to the transcript and check the persisted
 * `aster.row` metadata alongside the in-memory rows.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import { loadPiSdk } from '../src/agent/pi/sdk'
import { AsterPiEventMapper, SCREENSHOT_PLACEHOLDER } from '../src/agent/pi/events'

const tick = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve))

const assistantMessage = (content: Array<Record<string, unknown>>, stopReason: string, extra: Record<string, unknown> = {}) => ({
  role: 'assistant',
  content,
  api: 'openai-completions',
  provider: 'aster',
  model: 'test-model',
  usage: { input: 3, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 8, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason,
  timestamp: Date.now(),
  ...extra
})

test('user rows keep display text, assistant rows finalize lazily, and custom metadata follows the message entry', async () => {
  const sdk = await loadPiSdk()
  const manager = sdk.SessionManager.inMemory(process.cwd())
  let nextId = 0
  const mapper = new AsterPiEventMapper({
    sessionManager: manager,
    newId: () => `row-${++nextId}`,
    now: () => 100,
    engineId: 'pi',
    engineName: 'Pi',
    model: 'test-model'
  })

  const userId = mapper.beginPrompt({ text: 'display text', site: 'example.com' })
  assert.equal(mapper.rows[0]?.id, userId)

  const userMessage = { role: 'user', content: 'wire text', timestamp: 1 }
  mapper.apply({ type: 'message_start', message: userMessage } as unknown as AgentSessionEvent)
  const userEnd = { type: 'message_end', message: userMessage } as unknown as AgentSessionEvent
  mapper.apply(userEnd)
  manager.appendMessage((userEnd as unknown as { message: never }).message)
  await tick()
  assert.equal(mapper.rows.filter((row) => row.role === 'user').length, 1)
  assert.equal(mapper.rows[0]?.text, 'display text')
  assert.equal(mapper.rowById(userId)?.site, 'example.com')

  mapper.apply({ type: 'agent_start' } as AgentSessionEvent)
  const partial = assistantMessage([], 'pending')
  mapper.apply({ type: 'message_start', message: partial } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'message_update', message: partial, assistantMessageEvent: { type: 'text_delta', delta: 'hel' } } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'message_update', message: partial, assistantMessageEvent: { type: 'text_delta', delta: 'lo' } } as unknown as AgentSessionEvent)
  const assistantRow = mapper.rows.find((row) => row.role === 'assistant')
  assert.equal(assistantRow?.status, 'running')
  assert.equal(assistantRow?.text, 'hello')

  const finalMessage = assistantMessage([{ type: 'text', text: 'hello' }], 'stop')
  const assistantEnd = { type: 'message_end', message: finalMessage } as unknown as AgentSessionEvent
  mapper.apply(assistantEnd)
  manager.appendMessage((assistantEnd as unknown as { message: never }).message)
  await tick()
  assert.equal(assistantRow?.status, 'done')
  assert.equal(assistantRow?.endedAt, 100)
  assert.equal(mapper.lastAssistantUsage !== undefined, true)

  const entries = manager.getEntries()
  const custom = entries.filter((entry) => entry.type === 'custom' && entry.customType === 'aster.row')
  assert.equal(custom.length, 2)
  const assistantMeta = custom[1] as { data: Record<string, unknown> }
  assert.equal(assistantMeta.data.rowId, assistantRow?.id)
  assert.equal('text' in assistantMeta.data, false, 'assistant body stays in the message entry')
  assert.equal(assistantMeta.data.model, 'test-model')
  assert.equal(mapper.entryIdsByRowId.get(assistantRow!.id), custom[1]?.id)
  assert.ok(entries.indexOf(custom[1]!) > entries.findIndex((entry) => entry.type === 'message' && entry.message.role === 'assistant'))
})

test('tool-only rounds add no empty assistant row; tool rows carry full UI details but persist a screenshot placeholder', async () => {
  const sdk = await loadPiSdk()
  const manager = sdk.SessionManager.inMemory(process.cwd())
  let nextId = 0
  const mapper = new AsterPiEventMapper({ sessionManager: manager, newId: () => `row-${++nextId}`, now: () => 5 })

  mapper.apply({ type: 'agent_start' } as AgentSessionEvent)
  const toolAssistant = assistantMessage([{ type: 'toolCall', id: 'call-1', name: 'screenshot_tab', arguments: { tabId: 1 } }], 'toolUse')
  mapper.apply({ type: 'message_start', message: toolAssistant } as unknown as AgentSessionEvent)
  const toolAssistantEnd = { type: 'message_end', message: toolAssistant } as unknown as AgentSessionEvent
  mapper.apply(toolAssistantEnd)
  manager.appendMessage((toolAssistantEnd as unknown as { message: never }).message)
  await tick()
  assert.equal(mapper.rows.some((row) => row.role === 'assistant'), false)

  mapper.apply({ type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'screenshot_tab', args: { tabId: 1 } } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'tool_execution_update', toolCallId: 'call-1', partialResult: { details: { progress: 'half' } } } as unknown as AgentSessionEvent)
  const result = { content: [{ type: 'text', text: 'captured' }], details: { dataUrl: 'data:image/png;base64,AAAA', width: 10 } }
  mapper.apply({ type: 'tool_execution_end', toolCallId: 'call-1', result, isError: false } as unknown as AgentSessionEvent)
  const toolRow = mapper.rowByToolCallId('call-1')
  assert.equal(toolRow?.status, 'done')
  assert.equal((toolRow?.result as { dataUrl?: string }).dataUrl, 'data:image/png;base64,AAAA')

  const toolMessage = { role: 'toolResult', toolCallId: 'call-1', toolName: 'screenshot_tab', content: result.content, details: result.details, isError: false, timestamp: 1 }
  const toolEnd = { type: 'message_end', message: toolMessage } as unknown as AgentSessionEvent
  mapper.apply(toolEnd)
  const persistedMessage = (toolEnd as unknown as { message: { details: { dataUrl: string } } }).message
  assert.equal(persistedMessage.details.dataUrl, SCREENSHOT_PLACEHOLDER)
  manager.appendMessage(persistedMessage as never)
  await tick()

  const persisted = manager.getEntries().filter((entry) => entry.type === 'custom' && entry.customType === 'aster.row')
  const toolMeta = (persisted[0] as { data: Record<string, unknown> }).data
  assert.equal(toolMeta.rowId, mapper.rowByToolCallId('call-1')?.id)
  assert.equal(toolMeta.toolName, 'screenshot_tab')
  assert.equal((mapper.rowByToolCallId('call-1')?.result as { dataUrl?: string }).dataUrl, 'data:image/png;base64,AAAA')
})

test('aborted partial text stays stopped, errors record the message, and only completion continues the queue', () => {
  const mapper = new AsterPiEventMapper({ newId: (() => { let n = 0; return () => `row-${++n}` })(), now: () => 1 })
  mapper.apply({ type: 'agent_start' } as AgentSessionEvent)
  const partial = assistantMessage([], 'pending')
  mapper.apply({ type: 'message_start', message: partial } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'message_update', message: partial, assistantMessageEvent: { type: 'text_delta', delta: 'half' } } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'message_end', message: assistantMessage([{ type: 'text', text: 'half' }], 'aborted') } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'agent_settled', aborted: true } as unknown as AgentSessionEvent)
  const stopped = mapper.rows.find((row) => row.role === 'assistant')
  assert.equal(stopped?.status, 'stopped')
  assert.equal(stopped?.text, 'half')
  assert.equal(mapper.outcome, 'aborted')
  assert.equal(mapper.canContinueQueue, false)

  const errorMapper = new AsterPiEventMapper({ newId: () => 'row-error', now: () => 1 })
  errorMapper.apply({ type: 'agent_start' } as AgentSessionEvent)
  errorMapper.apply({ type: 'message_end', message: assistantMessage([{ type: 'text', text: 'part' }], 'error', { errorMessage: 'gateway failed' }) } as unknown as AgentSessionEvent)
  errorMapper.apply({ type: 'agent_end', messages: [] } as unknown as AgentSessionEvent)
  assert.equal(errorMapper.outcome, 'error')
  assert.equal(errorMapper.runtimeError, 'gateway failed')
  assert.equal(errorMapper.rows[0]?.status, 'error')
  assert.equal(errorMapper.canContinueQueue, false)

  const okMapper = new AsterPiEventMapper({ newId: () => 'row-ok', now: () => 1 })
  okMapper.apply({ type: 'agent_start' } as AgentSessionEvent)
  okMapper.apply({ type: 'agent_end', messages: [] } as unknown as AgentSessionEvent)
  okMapper.apply({ type: 'agent_settled', aborted: false } as unknown as AgentSessionEvent)
  assert.equal(okMapper.outcome, 'completed')
  assert.equal(okMapper.canContinueQueue, true)
})

test('UI-only rows, patches, stop marking, compaction errors, and external entry mappings are retained', async () => {
  const sdk = await loadPiSdk()
  const manager = sdk.SessionManager.inMemory(process.cwd())
  let nextId = 0
  const mapper = new AsterPiEventMapper({ sessionManager: manager, newId: () => `row-ui-${++nextId}`, now: () => 9 })
  mapper.addUiRow({ id: 'switch-1', role: 'assistant', kind: 'engine-switch', text: '', status: 'done', startedAt: 9, endedAt: 9 })
  mapper.patchRow('switch-1', { model: 'new-model' })
  assert.equal(mapper.rowById('switch-1')?.model, 'new-model')

  mapper.beginPrompt({ text: 'running' })
  mapper.apply({ type: 'agent_start' } as AgentSessionEvent)
  mapper.apply({ type: 'tool_execution_start', toolCallId: 'call-2', toolName: 'act', args: {} } as unknown as AgentSessionEvent)
  mapper.markStopped()
  assert.equal(mapper.rowByToolCallId('call-2')?.status, 'stopped')

  mapper.apply({ type: 'compaction_end', errorMessage: 'compact failed' } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'session_info_changed', name: 'Renamed' } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'thinking_level_changed', level: 'high' } as unknown as AgentSessionEvent)
  assert.equal(mapper.lastCompactionError, 'compact failed')
  assert.equal(mapper.chatName, 'Renamed')
  assert.equal(mapper.thinkingLevel, 'high')

  const customId = manager.appendCustomEntry('aster.row', { rowId: 'external-row', row: { id: 'external-row' } })
  mapper.apply({ type: 'entry_appended', entry: manager.getEntry(customId)! } as unknown as AgentSessionEvent)
  assert.equal(mapper.entryIdsByRowId.get('external-row'), customId)
})
