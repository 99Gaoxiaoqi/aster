/**
 * @kind experiment
 *
 * Lane A's fake-provider proofs for the pi-coding-agent foundation. A local OpenAI-compatible
 * server stands where the model would; the real SDK session, runtime, resource loader and guarded
 * tools run in this process. These tests prove the four contracts the lane is accepted on:
 *
 *   1. two tools in one assistant message execute strictly serially;
 *   2. a tool that never resolves still lets `session.abort()` settle inside the 2 s stop budget;
 *   3. `setActiveToolsByName` really changes the tool declarations sent to the provider;
 *   4. the event skeleton maps into Aster rows/status without an empty assistant row per tool round.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { ProviderConfig } from '../src/shared/types'
import type { ToolFunctionSpec } from '../src/agent/engines/contract'
import { STOP_BUDGET_MS } from '../src/agent/stop-timeout'
import { loadPiSdk } from '../src/agent/pi/sdk'
import { createAsterRuntimeForProvider, asterThinkingLevel } from '../src/agent/pi/runtime'
import { buildPiTools } from '../src/agent/pi/tools'
import { createAsterPiSession } from '../src/agent/pi/session'
import { AsterPiEventMapper } from '../src/agent/pi/events'
import { fitPiContext } from '../src/agent/pi/prompt-extension'
import { requestToolNames, startFakePiProvider, type FakePiProvider, type FakeProviderRound } from './support/pi-fake-provider'

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const toolSpec = (name: string): ToolFunctionSpec => ({
  name,
  description: 'Test tool ' + name,
  parameters: { type: 'object', properties: { x: { type: 'number' } }, additionalProperties: false }
})

const withFakeSession = async (
  script: FakeProviderRound[],
  toolNames: string[],
  execute: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>,
  options: {
    supportsImages?: boolean
    buildSystemPrompt?: () => string
    mapper?: AsterPiEventMapper
    activeTools?: string[]
  } = {}
): Promise<{
  fake: FakePiProvider
  session: Awaited<ReturnType<typeof createAsterPiSession>>['session']
  handle: Awaited<ReturnType<typeof createAsterPiSession>>
  mapper: AsterPiEventMapper
  dispose: () => Promise<void>
}> => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-pi-sdk-'))
  const fake = await startFakePiProvider(script)
  const provider: ProviderConfig = {
    baseUrl: fake.baseUrl,
    apiKey: 'test-key',
    model: 'fake-model',
    protocol: 'openai-chat',
    supportsImages: options.supportsImages ?? false
  }
  const { runtime, model } = await createAsterRuntimeForProvider(provider, {
    authPath: path.join(root, 'auth.json'),
    modelsPath: null
  })
  const tools = await buildPiTools({
    tools: toolNames.map(toolSpec),
    supportsImages: () => options.supportsImages ?? false,
    execute: (name, args, context) => execute(name, args, context.signal)
  })
  const sdk = await loadPiSdk()
  const mapper = options.mapper ?? new AsterPiEventMapper({ engineId: 'pi', engineName: 'Pi', model: 'fake-model' })
  const handle = await createAsterPiSession({
    cwd: root,
    agentDir: root,
    runtime,
    model,
    sessionManager: sdk.SessionManager.inMemory(root),
    systemPrompt: 'You are Aster.',
    ...(options.buildSystemPrompt === undefined ? {} : { buildSystemPrompt: options.buildSystemPrompt }),
    ...(options.activeTools === undefined ? {} : { activeTools: options.activeTools }),
    tools,
    onEvent: (event) => mapper.apply(event)
  })
  return {
    fake,
    session: handle.session,
    handle,
    mapper,
    dispose: async () => {
      handle.dispose()
      await fake.close()
      rmSync(root, { recursive: true, force: true })
    }
  }
}

test('two tools in one assistant message execute strictly serially', async () => {
  const order: string[] = []
  const env = await withFakeSession(
    [
      {
        toolCalls: [
          { id: 'call-a', name: 'slow_a', arguments: { x: 1 } },
          { id: 'call-b', name: 'slow_b', arguments: { x: 2 } }
        ]
      },
      { text: 'both finished' }
    ],
    ['slow_a', 'slow_b'],
    async (name) => {
      order.push(name + ':start')
      await wait(name === 'slow_a' ? 120 : 10)
      order.push(name + ':end')
      return { name }
    }
  )
  try {
    assert.equal(env.session.agent.toolExecution, 'sequential')
    const active = env.session.getActiveToolNames()
    assert.deepEqual(active.slice().sort(), ['slow_a', 'slow_b'])
    await env.session.prompt('run both')
    assert.deepEqual(order, ['slow_a:start', 'slow_a:end', 'slow_b:start', 'slow_b:end'])
  } finally {
    await env.dispose()
  }
})

test('a never-resolving tool still lets abort() settle within the 2 s stop budget', async () => {
  const toolStarted = Promise.withResolvers<void>()
  let sawAbort = false
  const env = await withFakeSession(
    [{ toolCalls: [{ id: 'call-hang', name: 'hang_forever', arguments: {} }] }, { text: 'should not be reached' }],
    ['hang_forever'],
    (_name, _args, signal) => {
      signal?.addEventListener('abort', () => {
        sawAbort = true
      })
      toolStarted.resolve()
      return new Promise<never>(() => undefined)
    }
  )
  try {
    const running = env.session.prompt('hang').catch(() => undefined)
    await toolStarted.promise
    const startedAt = Date.now()
    await env.session.abort()
    await Promise.race([running, wait(5000)])
    const elapsed = Date.now() - startedAt
    assert.ok(sawAbort, 'the tool received the abort signal')
    assert.ok(elapsed < STOP_BUDGET_MS, 'abort settled in ' + elapsed + ' ms (budget ' + STOP_BUDGET_MS + ' ms)')
    assert.equal(env.session.isStreaming, false)
  } finally {
    await env.dispose()
  }
})

test('setActiveToolsByName changes the tool declarations in the provider request', async () => {
  const env = await withFakeSession(
    [{ text: 'first' }, { text: 'second' }],
    ['alpha', 'beta', 'gamma'],
    async () => ({ ok: true }),
    { buildSystemPrompt: () => 'DYNAMIC SYSTEM PROMPT' }
  )
  try {
    env.session.setActiveToolsByName(['alpha', 'beta'])
    await env.session.prompt('one')
    assert.deepEqual(requestToolNames(env.fake.bodies[0] ?? {}).sort(), ['alpha', 'beta'])

    env.session.setActiveToolsByName(['beta', 'gamma'])
    await env.session.prompt('two')
    assert.deepEqual(requestToolNames(env.fake.bodies[1] ?? {}).sort(), ['beta', 'gamma'])

    const system = JSON.stringify(env.fake.bodies[0] ?? {})
    assert.match(system, /DYNAMIC SYSTEM PROMPT/)
  } finally {
    await env.dispose()
  }
})

test('event skeleton maps into Aster rows: user, assistant, tool, assistant', async () => {
  const env = await withFakeSession(
    [
      { text: 'Checking first. ', toolCalls: [{ id: 'call-echo', name: 'echo', arguments: { x: 7 } }] },
      { text: 'All done.' }
    ],
    ['echo'],
    async (_name, args) => ({ echoed: args, ok: true })
  )
  try {
    env.mapper.beginPrompt({ text: 'please echo' })
    await env.session.prompt('please echo')

    assert.equal(env.mapper.status, 'idle')
    assert.equal(env.mapper.outcome, 'completed')
    assert.equal(env.mapper.settled, true)
    assert.equal(env.mapper.canContinueQueue, true)
    assert.equal(env.mapper.runtimeError, undefined)

    const rows = env.mapper.rows
    assert.equal(rows.length, 4)
    assert.deepEqual(
      rows.map((row) => row.role),
      ['user', 'assistant', 'tool', 'assistant']
    )
    assert.equal(rows[0]?.text, 'please echo')
    assert.equal(rows[1]?.text, 'Checking first. ')
    assert.equal(rows[1]?.status, 'done')
    assert.equal(rows[2]?.toolName, 'echo')
    assert.deepEqual(rows[2]?.args, { x: 7 })
    assert.equal(rows[2]?.status, 'done')
    assert.deepEqual(rows[2]?.result, { echoed: { x: 7 }, ok: true })
    assert.ok((rows[2]?.startedAt ?? 0) <= (rows[2]?.endedAt ?? 0))
    assert.equal(rows[3]?.text, 'All done.')
    assert.equal(rows[3]?.status, 'done')
  } finally {
    await env.dispose()
  }
})

test('event mapper classifies assistant error and aborted endings without continuing the queue', () => {
  const errorMapper = new AsterPiEventMapper()
  errorMapper.apply({ type: 'agent_start' } as never)
  errorMapper.apply({ type: 'message_start', message: { role: 'assistant' } } as never)
  errorMapper.apply({
    type: 'message_update',
    message: { role: 'assistant' },
    assistantMessageEvent: { type: 'text_delta', delta: 'partial' }
  } as never)
  errorMapper.apply({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'partial' }],
      stopReason: 'error',
      errorMessage: 'boom'
    }
  } as never)
  errorMapper.apply({ type: 'agent_end', messages: [], willRetry: false } as never)
  errorMapper.apply({ type: 'agent_settled', aborted: false } as never)
  assert.equal(errorMapper.rows[0]?.text, 'partial')
  assert.equal(errorMapper.rows[0]?.status, 'error')
  assert.equal(errorMapper.runtimeError, 'boom')
  assert.equal(errorMapper.outcome, 'error')
  assert.equal(errorMapper.status, 'error')
  assert.equal(errorMapper.canContinueQueue, false)

  const abortedMapper = new AsterPiEventMapper()
  abortedMapper.apply({ type: 'agent_start' } as never)
  abortedMapper.apply({ type: 'message_start', message: { role: 'assistant' } } as never)
  abortedMapper.apply({
    type: 'message_update',
    message: { role: 'assistant' },
    assistantMessageEvent: { type: 'text_delta', delta: 'half' }
  } as never)
  abortedMapper.apply({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text: 'half' }], stopReason: 'aborted' }
  } as never)
  abortedMapper.apply({ type: 'agent_end', messages: [], willRetry: false } as never)
  abortedMapper.apply({ type: 'agent_settled', aborted: true } as never)
  assert.equal(abortedMapper.rows[0]?.status, 'stopped')
  assert.equal(abortedMapper.outcome, 'aborted')
  assert.equal(abortedMapper.status, 'idle')
  assert.equal(abortedMapper.canContinueQueue, false)
})

test('tool errors become error rows with the message kept for the UI', () => {
  const mapper = new AsterPiEventMapper()
  mapper.apply({ type: 'agent_start' } as never)
  mapper.apply({ type: 'tool_execution_start', toolCallId: 'c1', toolName: 'act', args: { ref: 'e1' } } as never)
  mapper.apply({
    type: 'tool_execution_end',
    toolCallId: 'c1',
    toolName: 'act',
    isError: true,
    result: { content: [{ type: 'text', text: '{"error":"no such element"}' }], details: { error: 'no such element' } }
  } as never)
  const row = mapper.rows[0]
  assert.equal(row?.role, 'tool')
  assert.equal(row?.status, 'error')
  assert.equal(row?.text, 'no such element')
  assert.deepEqual(row?.result, { error: 'no such element' })
})

test('fitPiContext keeps system and newest user, compresses old tool results, drops old turns', () => {
  const messages = [
    { role: 'system', content: 'SYSTEM' },
    { role: 'user', content: 'old question' },
    { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'read_tab', arguments: {} }] },
    { role: 'toolResult', toolCallId: 't1', toolName: 'read_tab', content: 'x'.repeat(5000), isError: false },
    { role: 'user', content: 'newest question' }
  ]
  const compressed = fitPiContext(messages, 60_000, 400)
  assert.equal(compressed[0]?.role, 'system')
  assert.equal(compressed[compressed.length - 1]?.content, 'newest question')
  assert.ok(compressed.some((message) => message.role === 'toolResult' && /omitted/.test(String(message.content))))
  assert.equal(JSON.stringify(messages).includes('x'.repeat(5000)), true, 'input messages were not mutated')

  const tight = fitPiContext(messages, 60_000, 100)
  assert.equal(tight[0]?.role, 'system', 'system message survives turn drops')
  assert.equal(tight[tight.length - 1]?.content, 'newest question')
  assert.ok(!tight.some((message) => message.content === 'old question'), 'old user turn was dropped')
})

test('asterThinkingLevel maps known effort levels and defaults to off', () => {
  assert.equal(asterThinkingLevel('high'), 'high')
  assert.equal(asterThinkingLevel('max'), 'max')
  assert.equal(asterThinkingLevel(null), 'off')
  assert.equal(asterThinkingLevel('turbo'), 'off')
})
