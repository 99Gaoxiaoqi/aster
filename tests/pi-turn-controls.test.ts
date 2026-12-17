import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { AgentSessionEvent, ToolDefinition, ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { Model } from '@earendil-works/pi-ai'
import type { ProviderConfig } from '../src/shared/types'
import { enqueueMessage, holdPendingSteers, summarizeQueue, type QueueItem } from '../src/agent/message-queue'
import { wireTextFor } from '../src/agent/wire-text'
import { holdQueuedSteers, markSteerDelivered, queueRunningPrompt, withdrawQueuedPrompt, type QueueControlPort } from '../src/agent/pi/turn-controller'
import { clearPiQueue, steerQueuedItem, withdrawQueuedMessage, type TurnQueueSession } from '../src/agent/pi/turn-queue'
import { prepareRetryTurn } from '../src/agent/pi/retry-turn'
import { loadPiSdk } from '../src/agent/pi/sdk'
import { createAsterRuntimeForProvider } from '../src/agent/pi/runtime'
import { createAsterPiSession } from '../src/agent/pi/session'
import { buildPiTools } from '../src/agent/pi/tools'
import { AsterPiEventMapper } from '../src/agent/pi/events'
import { projectPiChatEntries } from '../src/shared/pi-chat-projection'
import { startFakePiProvider, type FakePiProvider, type FakeProviderRound } from './support/pi-fake-provider'

const queued = (id: string, text: string, mode: 'steer' | 'followUp', createdAt = 1): QueueItem => ({
  id,
  request: { text, mode },
  createdAt,
  mode
})

test('queue entries keep steer and followUp distinct, and a stop holds steers as follow-ups', () => {
  const first = enqueueMessage([], { text: 'steer me', mode: 'steer' }, 1, 'a')
  const second = enqueueMessage(first.items, { text: 'later', mode: 'followUp' }, 2, 'b')
  assert.deepEqual(summarizeQueue(second.items).map((item) => [item.id, item.mode]), [
    ['a', 'steer'],
    ['b', 'followUp']
  ])
  assert.deepEqual(holdPendingSteers(second.items).map((item) => item.mode), ['followUp', 'followUp'])
  assert.equal(holdPendingSteers([queued('s', 'x', 'steer')])[0]?.mode, 'followUp')
})

test('wire text preserves user wording, tab facts, references, and escapes attribute values', () => {
  const request = {
    text: 'summarise <this>',
    activeTabId: 7,
    references: [{ tabId: 3, title: 'A "quoted" <page> & more', url: 'https://example.com/?a=1&b=2' }],
    skill: 'read "x" & <y>'
  }
  const wire = wireTextFor(request)
  assert.equal(
    wire,
    [
      'summarise <this>',
      '<active-tab id="7" />',
      '<tab id="3" title="A &quot;quoted&quot; &lt;page&gt; &amp; more" url="https://example.com/?a=1&amp;b=2" />',
      '<skill name="read &quot;x&quot; &amp; &lt;y&gt;" instruction="Read this skill with read_skill before answering." />'
    ].join('\n\n')
  )
  assert.equal(wireTextFor({ text: 'plain' }), 'plain')
})

test('withdrawing one queued message re-steers only the remaining pending steers', async () => {
  const waiting = ['a', 'b']
  const calls: Array<{ kind: string; text?: string }> = []
  const session: TurnQueueSession = {
    clearQueue: () => {
      calls.push({ kind: 'clear' })
      const steering = [...waiting]
      waiting.length = 0
      return { steering, followUp: [] }
    },
    steer: async (text: string) => {
      calls.push({ kind: 'steer', text })
      waiting.push(text)
      return 'queued' as const
    }
  }
  const items: QueueItem[] = [queued('a', 'a', 'steer'), queued('b', 'b', 'steer'), queued('c', 'c', 'followUp')]
  const result = await withdrawQueuedMessage(session, items, 'b')
  assert.ok(result !== null)
  assert.equal(result.item.id, 'b')
  assert.equal(result.selectedDelivered, false)
  assert.deepEqual(result.items.map((item) => item.id), ['a', 'c'])
  assert.deepEqual(calls, [{ kind: 'clear' }, { kind: 'steer', text: 'a' }])
  assert.deepEqual(waiting, ['a'])
})

test('withdrawing a steer pi already delivered leaves the remaining steering intact and reports delivery', async () => {
  const calls: Array<{ kind: string; text?: string }> = []
  const session: TurnQueueSession = {
    clearQueue: () => {
      calls.push({ kind: 'clear' })
      return { steering: ['b'], followUp: [] }
    },
    steer: async (text: string) => {
      calls.push({ kind: 'steer', text })
      return 'queued' as const
    }
  }
  const result = await withdrawQueuedMessage(
    session,
    [queued('a', 'a', 'steer'), queued('b', 'b', 'steer'), queued('c', 'c', 'followUp')],
    'a'
  )
  assert.ok(result !== null)
  assert.equal(result.selectedDelivered, true)
  assert.deepEqual(result.items.map((item) => item.id), ['b', 'c'])
  assert.deepEqual(calls, [{ kind: 'clear' }, { kind: 'steer', text: 'b' }])
})

test('withdrawing a follow-up never touches the live pi queue; withdrawing a missing id is a no-op', async () => {
  let cleared = 0
  const session: TurnQueueSession = {
    clearQueue: () => {
      cleared += 1
      return { steering: [], followUp: [] }
    },
    steer: async () => 'queued' as const
  }
  const items = [queued('c', 'c', 'followUp')]
  const result = await withdrawQueuedMessage(session, items, 'c')
  assert.ok(result !== null)
  assert.deepEqual(result.items, [])
  assert.equal(result.selectedDelivered, false)
  assert.equal(cleared, 0)
  assert.equal(await withdrawQueuedMessage(session, items, 'missing'), null)
})

test('steering and clearing use the session queue primitives', async () => {
  const calls: string[] = []
  const session: TurnQueueSession = {
    clearQueue: () => {
      calls.push('clear')
      return { steering: [], followUp: [] }
    },
    steer: async (text: string) => {
      calls.push('steer:' + text)
      return 'queued' as const
    }
  }
  await steerQueuedItem(session, queued('a', 'hello', 'steer'))
  clearPiQueue(session)
  assert.deepEqual(calls, ['steer:hello', 'clear'])
})

test('the event mapper exposes auto retry and hides a failed attempt that is being retried', () => {
  const mapper = new AsterPiEventMapper({ newId: (() => { let n = 0; return () => `row-${++n}` })(), now: () => 10 })
  mapper.beginPrompt({ text: 'hello' })
  const errorMessage = {
    role: 'assistant',
    content: [{ type: 'text', text: 'failed bit' }],
    stopReason: 'error',
    errorMessage: 'overloaded',
    timestamp: 1
  }
  mapper.apply({ type: 'agent_start' } as AgentSessionEvent)
  mapper.apply({ type: 'message_end', message: errorMessage } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'agent_end', messages: [errorMessage] } as unknown as AgentSessionEvent)
  assert.equal(mapper.outcome, 'error')
  assert.equal(mapper.rows.filter((row) => row.role === 'assistant').length, 1)

  mapper.apply({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: 'overloaded' } as unknown as AgentSessionEvent)
  assert.deepEqual(mapper.retry, { attempt: 1, maxAttempts: 3, delayMs: 2000, error: 'overloaded' })
  assert.equal(mapper.outcome, null)
  assert.equal(mapper.runtimeError, undefined)
  assert.equal(mapper.rows.some((row) => row.role === 'assistant' && row.status === 'error'), false)

  mapper.apply({ type: 'auto_retry_end', success: false, attempt: 1 } as unknown as AgentSessionEvent)
  assert.equal(mapper.retry, undefined)
  mapper.apply({ type: 'auto_retry_start', attempt: 2, maxAttempts: 3, delayMs: 4000, errorMessage: 'still busy' } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'message_end', message: { ...errorMessage, content: [{ type: 'text', text: 'ok now' }], stopReason: 'stop', errorMessage: undefined } } as unknown as AgentSessionEvent)
  mapper.apply({ type: 'auto_retry_end', success: true, attempt: 2 } as unknown as AgentSessionEvent)
  assert.equal(mapper.retry, undefined)
  assert.equal(mapper.rows.filter((row) => row.role === 'assistant').length, 1)
  assert.equal(mapper.rows.find((row) => row.role === 'assistant')?.text, 'ok now')
})

test('a pending steer has no row until it arrives, and arrives with its stored display text', () => {
  const delivered: string[] = []
  const mapper = new AsterPiEventMapper({ newId: (() => { let n = 0; return () => `row-${++n}` })(), now: () => 1, onSteerDelivered: (wire) => delivered.push(wire) })
  const wire = 'wire text with <active-tab id="2" />'
  mapper.expectDelivery(wire, { text: 'shown text' })
  assert.equal(mapper.rows.length, 0)
  mapper.apply({ type: 'message_start', message: { role: 'user', content: wire, timestamp: 1 } } as unknown as AgentSessionEvent)
  assert.deepEqual(delivered, [wire])
  assert.equal(mapper.rows[0]?.text, 'shown text')
  mapper.forgetDelivery('never delivered')
  mapper.apply({ type: 'message_start', message: { role: 'user', content: 'plain', timestamp: 2 } } as unknown as AgentSessionEvent)
  assert.equal(mapper.rows.at(-1)?.text, 'plain')
  assert.deepEqual(delivered, [wire], 'an ordinary user message is not reported as a delivered steer')
})

test('markSteerDelivered drops only the first matching steer from the Aster queue', () => {
  const env = controlPort()
  env.port.setQueue([queued('a', 'now', 'steer'), queued('b', 'now', 'followUp'), queued('c', 'now', 'steer')])
  markSteerDelivered(env.port, 'now')
  assert.deepEqual(env.getQueue().map((item) => item.id), ['b', 'c'])
  let post = 0
  const countPort: QueueControlPort = {
    ...env.port,
    getQueue: () => [],
    setQueue: () => {},
    emit: () => { post += 1 }
  }
  markSteerDelivered(countPort, 'not queued')
  assert.equal(post, 0)
})

test('projection omits an assistant entry hidden by a null context edit', async () => {
  const sdk = await loadPiSdk()
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-pi-context-edit-'))
  try {
    const manager = sdk.SessionManager.inMemory(root)
    manager.appendMessage({ role: 'user', content: 'hello', timestamp: 1 } as never)
    const assistantId = manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'failed attempt' }],
      stopReason: 'error',
      timestamp: 2
    } as never)
    manager.appendContextEdit(assistantId, null)
    const projection = projectPiChatEntries(manager.getEntries(), { chatId: 'c', header: manager.getHeader() as never, leafId: manager.getLeafId() as string })
    assert.equal(projection.messages.some((row) => row.role === 'assistant'), false)
    assert.equal(projection.messages.filter((row) => row.role === 'user').length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const controlPort = (active = true) => {
  let queue: QueueItem[] = []
  const calls: string[] = []
  let currentActive = active
  const port: QueueControlPort = {
    getQueue: () => queue,
    setQueue: (items) => { queue = items },
    live: {
      session: {
        steer: async (text: string) => { calls.push('steer:' + text); return 'queued' as const },
        clearQueue: () => { calls.push('clear'); return { steering: [], followUp: [] } }
      },
      mapper: {
        expectDelivery: (wire) => calls.push('expect:' + wire),
        forgetDelivery: (wire) => calls.push('forget:' + wire),
        clearPendingDeliveries: () => calls.push('clear-pending')
      }
    },
    isActive: () => currentActive,
    emit: () => calls.push('emit'),
    continueQueue: () => calls.push('continue')
  }
  return { port, calls, setActive: (value: boolean) => { currentActive = value }, getQueue: () => queue }
}

test('running prompt routing steers live, queues follow-ups without steering, and demotes a steer if the run ended', async () => {
  const follow = controlPort()
  const queuedFollow = await queueRunningPrompt({ text: 'later', mode: 'followUp' }, follow.port)
  assert.equal(queuedFollow.queued, true)
  assert.equal(follow.getQueue()[0]?.mode, 'followUp')
  assert.deepEqual(follow.calls.filter((call) => call.startsWith('steer:')), [])

  const steer = controlPort()
  const queuedSteer = await queueRunningPrompt({ text: 'now', mode: 'steer' }, steer.port)
  assert.equal(steer.getQueue()[0]?.id, queuedSteer.id)
  assert.equal(steer.getQueue()[0]?.mode, 'steer')
  assert.deepEqual(steer.calls.filter((call) => call.startsWith('steer:')), ['steer:now'])
  assert.ok(steer.calls.includes('expect:now'))

  const ending = controlPort(true)
  const steerSession = ending.port.live!.session
  ending.port.live!.session = {
    steer: async (text: string) => {
      ending.calls.push('steer:' + text)
      ending.setActive(false)
      return 'queued' as const
    },
    clearQueue: steerSession.clearQueue
  }
  await queueRunningPrompt({ text: 'late', mode: 'steer' }, ending.port)
  assert.equal(ending.getQueue()[0]?.mode, 'followUp')
  assert.ok(ending.calls.includes('clear'))
  assert.ok(ending.calls.includes('continue'))
  assert.ok(ending.calls.includes('clear-pending'))
})

test('withdrawQueuedPrompt withdraws through the port and forgets only an undelivered steer', async () => {
  const env = controlPort()
  env.port.live!.session.clearQueue = () => ({ steering: ['hello'], followUp: [] })
  env.port.setQueue([queued('a', 'hello', 'steer'), queued('b', 'later', 'followUp')])
  const removed = await withdrawQueuedPrompt('a', env.port)
  assert.equal(removed?.id, 'a')
  assert.deepEqual(env.getQueue().map((item) => item.id), ['b'])
  assert.ok(env.calls.includes('forget:hello'))
  assert.equal(await withdrawQueuedPrompt('missing', env.port), null)
})

test('holdQueuedSteers clears pi and demotes steers to follow-ups', () => {
  const env = controlPort()
  env.port.setQueue([queued('a', 'hello', 'steer'), queued('b', 'later', 'followUp')])
  holdQueuedSteers(env.port)
  assert.deepEqual(env.getQueue().map((item) => item.mode), ['followUp', 'followUp'])
  assert.ok(env.calls.includes('clear'))
  assert.ok(env.calls.includes('clear-pending'))
})

const tool = (name: string): ToolDefinition => ({
  name,
  label: name,
  description: 'test ' + name,
  parameters: { type: 'object', properties: {}, additionalProperties: false } as never,
  execute: async () => ({ content: [{ type: 'text', text: name }], details: {} })
})

const withRealSession = async (
  script: FakeProviderRound[],
  options: {
    retry?: { enabled?: boolean; maxRetries?: number; baseDelayMs?: number; maxAgentDelayMs?: number }
    tools?: ToolDefinition[]
    onEvent?: (event: AgentSessionEvent) => void
  } = {}
) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-pi-controls-'))
  const fake = await startFakePiProvider(script)
  const provider: ProviderConfig = {
    baseUrl: fake.baseUrl,
    apiKey: 'test-key',
    model: 'fake-model',
    protocol: 'openai-chat',
    supportsImages: false
  }
  const { runtime, model } = await createAsterRuntimeForProvider(provider, {
    authPath: path.join(root, 'auth.json'),
    modelsPath: null
  })
  const sdk = await loadPiSdk()
  const manager = sdk.SessionManager.inMemory(root)
  const handle = await createAsterPiSession({
    cwd: root,
    agentDir: root,
    runtime: runtime as unknown as ModelRuntime,
    model: model as Model<string>,
    sessionManager: manager,
    systemPrompt: 'You are Aster.',
    ...(options.retry === undefined ? {} : { retry: options.retry }),
    tools: options.tools ?? [tool('wait_tool')],
    ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent })
  })
  return {
    fake,
    handle,
    session: handle.session,
    manager,
    dispose: async () => {
      handle.dispose()
      await fake.close()
      rmSync(root, { recursive: true, force: true })
    }
  }
}

test('Aster session default retry settings match Kaze without an explicit override', async () => {
  const env = await withRealSession([])
  try {
    assert.deepEqual(env.handle.settingsManager.getRetrySettings(), {
      enabled: true,
      maxRetries: 3,
      baseDelayMs: 2000,
      maxAgentDelayMs: 60000
    })
  } finally {
    await env.dispose()
  }
})

test('auto retry defaults match Kaze and abort cancels the backoff without a second request', async () => {
  const events: AgentSessionEvent[] = []
  const started = Promise.withResolvers<void>()
  const env = await withRealSession([{ status: 503, errorMessage: 'overloaded' }], {
    retry: { maxRetries: 3, baseDelayMs: 5000, maxAgentDelayMs: 60000 },
    onEvent: (event) => {
      events.push(event)
      if (event.type === 'auto_retry_start') started.resolve()
    }
  })
  try {
    assert.deepEqual(env.handle.settingsManager.getRetrySettings(), {
      enabled: true,
      maxRetries: 3,
      baseDelayMs: 5000,
      maxAgentDelayMs: 60000
    })
    const running = env.session.prompt('hello')
    await started.promise
    assert.ok(events.some((event) => event.type === 'auto_retry_start' && event.attempt === 1 && event.maxAttempts === 3))
    const before = Date.now()
    await env.session.abort()
    await running
    assert.ok(Date.now() - before < 1500, 'aborting retry backoff should settle promptly')
    assert.equal(env.fake.bodies.length, 1)
    const ended = events.filter((event) => event.type === 'auto_retry_end')
    assert.equal(ended.length, 1)
    assert.equal((ended[0] as { success?: boolean }).success, false)
  } finally {
    await env.dispose()
  }
})

test('a retryable 503 recovers, and reload hides the failed attempt via the persisted context edit', async () => {
  const events: AgentSessionEvent[] = []
  const env = await withRealSession([{ status: 503, errorMessage: 'overloaded' }, { text: 'recovered answer' }], {
    retry: { maxRetries: 3, baseDelayMs: 1, maxAgentDelayMs: 10 },
    onEvent: (event) => events.push(event)
  })
  try {
    await env.session.prompt('hello')
    assert.ok(events.some((event) => event.type === 'auto_retry_start' && event.attempt === 1))
    assert.ok(events.some((event) => event.type === 'auto_retry_end' && event.success === true))
    assert.ok(env.fake.bodies.length >= 2)
    const projection = projectPiChatEntries(env.manager.getEntries(), {
      chatId: 'c',
      header: env.manager.getHeader() as never,
      leafId: env.manager.getLeafId() as string
    })
    assert.deepEqual(
      projection.messages.filter((row) => row.role === 'assistant').map((row) => row.text),
      ['recovered answer']
    )
  } finally {
    await env.dispose()
  }
})

test('a non-retryable client error is not retried', async () => {
  const events: AgentSessionEvent[] = []
  const env = await withRealSession([{ status: 400, errorMessage: 'invalid request' }], {
    retry: { maxRetries: 3, baseDelayMs: 1, maxAgentDelayMs: 10 },
    onEvent: (event) => events.push(event)
  })
  try {
    await env.session.prompt('hello')
    assert.equal(events.some((event) => event.type === 'auto_retry_start'), false)
    assert.equal(env.fake.bodies.length, 1)
  } finally {
    await env.dispose()
  }
})

test('steer is delivered to the model after the live tool step and not before the request that is already running', async () => {
  const gate = Promise.withResolvers<void>()
  const toolStarted = Promise.withResolvers<void>()
  let toolCalls = 0
  const waitTool: ToolDefinition = {
    name: 'wait_tool',
    label: 'wait_tool',
    description: 'waits',
    parameters: { type: 'object', properties: {}, additionalProperties: false } as never,
    execute: async () => {
      toolCalls += 1
      toolStarted.resolve()
      await gate.promise
      return { content: [{ type: 'text', text: 'done' }], details: {} }
    }
  }
  const env = await withRealSession(
    [{ toolCalls: [{ id: 'call-wait', name: 'wait_tool', arguments: {} }] }, { text: 'steered answer' }],
    { tools: [waitTool] }
  )
  try {
    const delivered: string[] = []
    const mapper = new AsterPiEventMapper({ onSteerDelivered: (wire) => delivered.push(wire) })
    const unsubscribe = env.session.subscribe((event) => mapper.apply(event))
    mapper.beginPrompt({ text: 'start' })
    mapper.expectDelivery('change course', { text: 'change course' })
    const running = env.session.prompt('start')
    await toolStarted.promise
    await env.session.steer('change course')
    assert.equal(env.fake.bodies.length, 1, 'steer must not be sent while the current request is still running')
    gate.resolve()
    await running
    assert.equal(toolCalls, 1)
    assert.equal(env.fake.bodies.length, 2)
    const second = JSON.stringify(env.fake.bodies[1])
    assert.ok(second.includes('change course'), 'the follow-up model request carries the steering message')
    assert.equal(JSON.stringify(env.fake.bodies[0]).includes('change course'), false)
    assert.deepEqual(delivered, ['change course'], 'pi delivery notifies the queue owner')
    assert.ok(mapper.rows.some((row) => row.role === 'user' && row.text === 'change course'))
    unsubscribe()
  } finally {
    gate.resolve()
    await env.dispose()
  }
})

test('the agent protocol wires queue removal and retry through the foreground chat runtime', () => {
  const root = process.env.ASTER_REPO_ROOT ?? process.cwd()
  const source = readFileSync(path.join(root, 'src/agent/index.ts'), 'utf8')
  assert.match(
    source,
    /message\.method === 'queueRemove'[\s\S]*?withdrawQueuedPrompt\(message\.params\.id, queuePort\(rt\)\)/,
    'queue removal must withdraw from the chat runtime that owns the queue'
  )
  assert.match(source, /message\.method === 'retry'[\s\S]*?result = await retryTurn\(\)/, 'retry must be dispatched to the running chat')
  assert.match(
    source,
    /const queuePort = \(rt: ChatRuntime\): QueueControlPort => \(\{[\s\S]*?getQueue: \(\) => rt\.queue,[\s\S]*?setQueue: \(items\) => writeQueue\(rt, items\)/,
    'the queue port must read and write the per-chat runtime, not the foreground-only shell'
  )
  assert.match(
    source,
    /async function retryTurn\(\): Promise<AgentState> \{[\s\S]*?retryLastTurn\(\{[\s\S]*?startPrompt: \(request, wireText\) => startPrompt\(rt, request, wireText\)/,
    'in-place retry must restart the same chat runtime with the original wire text'
  )
})

test('in-place retry moves the leaf before the last user message and appends one user entry', async () => {
  const env = await withRealSession([{ text: 'first answer' }, { text: 'second answer' }])
  try {
    const mapper = new AsterPiEventMapper({ sessionManager: env.manager, engineId: 'pi', model: 'fake-model' })
    const unsubscribe = env.session.subscribe((event) => mapper.apply(event))
    await env.session.prompt('first question')
    unsubscribe()
    const beforeUserCount = env.manager.getBranch().filter((entry) => entry.type === 'message' && entry.message.role === 'user').length
    assert.equal(beforeUserCount, 1)
    const plan = await prepareRetryTurn(env.session, env.manager, 'chat-1', mapper.rows)
    assert.ok(plan !== null)
    assert.equal(plan.request.text, 'first question')
    assert.equal(plan.wireText, 'first question')
    assert.equal(env.manager.getBranch().filter((entry) => entry.type === 'message' && entry.message.role === 'user').length, 0)
    await env.session.prompt(plan.wireText)
    const branch = env.manager.getBranch()
    assert.equal(branch.filter((entry) => entry.type === 'message' && entry.message.role === 'user').length, 1)
    assert.equal(branch.filter((entry) => entry.type === 'message' && entry.message.role === 'assistant').length, 1)
  } finally {
    await env.dispose()
  }
})
