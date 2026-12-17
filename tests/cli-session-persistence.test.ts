/**
 * @kind regression
 *
 * CLI native sessions must survive an app restart without changing the chat protocol or ChatRuntime.
 * The native id is stored beside the chat record, read back by a fresh CLI runner, forgotten on engine
 * switch / deletion, and replaced by a fresh transcript turn when the CLI has pruned the old session.
 */
import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import test from 'node:test'

import type { StoredWireMessage } from '../src/agent/chat-store'
import type { EngineTurnRequest } from '../src/agent/engine'
import type { CliNativeSessionStore } from '../src/agent/engines/contract'
import type { CliEngineHost } from '../src/agent/engines/cli'
import {
  createCliEngine,
  forgetChatCliSessions,
  forgetCliSession
} from '../src/agent/engines/cli'
import { ChatSessionStore } from '../src/agent/pi/chat-sessions'
import { CLAUDE_ENGINE, CODEX_ENGINE } from '../src/shared/engines'

const toolSpec = {
  name: 'read_tab',
  description: 'read a tab',
  parameters: { type: 'object' as const, properties: {}, additionalProperties: false as const }
}

interface FakeChild extends EventEmitter {
  stdout: PassThrough
  stderr: PassThrough
  stdin: Writable
  stdinText(): string
  pid: number
  kill(): boolean
}

const fakeChild = (): FakeChild => {
  const child = new EventEmitter() as unknown as FakeChild
  const chunks: string[] = []
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(chunk.toString())
      done()
    }
  })
  child.stdinText = () => chunks.join('')
  child.pid = 4242
  child.kill = () => true
  return child
}

const finishChild = (child: FakeChild, stdout: string, code: number, stderr = ''): void => {
  if (stderr !== '') child.stderr.write(stderr)
  if (stdout !== '') child.stdout.write(stdout)
  child.stdout.end()
  child.stderr.end()
  queueMicrotask(() => child.emit('close', code))
}

const launchQueue = () => {
  const children: FakeChild[] = []
  const launched: Array<{ command: string; args: readonly string[] }> = []
  const waiters: Array<() => void> = []
  const launch = (host: CliEngineHost) => (command: string, args: readonly string[]) => {
    const child = fakeChild()
    children.push(child)
    launched.push({ command, args: [...args] })
    void host
    waiters.shift()?.()
    return child as unknown as ChildProcess
  }
  const next = async (index: number): Promise<FakeChild> => {
    while (children.length <= index) {
      const { promise, resolve } = Promise.withResolvers<void>()
      waiters.push(resolve)
      await promise
    }
    return children[index]!
  }
  return { launched, launch, next }
}

const nativeSessionsFor = (store: ChatSessionStore): CliNativeSessionStore => ({
  read: (engineId, conversationId) => store.nativeSession(conversationId, engineId),
  write: (engineId, conversationId, sessionId) => {
    store.rememberNativeSession(conversationId, engineId, sessionId)
  },
  forget: (engineId, conversationId) => {
    store.forgetNativeSession(conversationId, engineId)
  }
})

const hostIn = (directory: string, store?: ChatSessionStore): CliEngineHost => {
  let allowed: readonly string[] = []
  return {
    tools: [toolSpec],
    allowedTools: () => allowed,
    setAllowedTools: (names) => {
      allowed = [...names]
    },
    call: async () => ({ ok: true }),
    runtimeDirectory: directory,
    bridgePath: join(directory, 'bridge.js'),
    execPath: process.execPath,
    platform: 'linux',
    ...(store === undefined ? {} : { nativeSessions: nativeSessionsFor(store) })
  }
}

const endpoint = async () => ({ url: 'http://127.0.0.1:1', token: 'test', close: async () => undefined })

const requestFor = (history: readonly StoredWireMessage[], conversationId: string): EngineTurnRequest => ({
  history,
  systemPrompt: 'System.',
  tools: [toolSpec],
  model: 'default',
  conversationId,
  effort: null,
  budgetTokens: 60_000,
  signal: new AbortController().signal,
  onText: () => undefined
})

const withTemp = async (run: (directory: string) => Promise<void>): Promise<void> => {
  const directory = mkdtempSync(join(os.tmpdir(), 'aster-cli-persistence-'))
  try {
    await run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const sidecar = (directory: string, chatId: string): string =>
  join(directory, 'native-sessions', `${chatId}.json`)

test('a Codex session id persists beside the chat and a fresh runner resumes it after restart', async () => {
  await withTemp(async (directory) => {
    const chatId = '11111111-1111-4111-8111-111111111111'
    const store = new ChatSessionStore({ directory, cwd: directory })
    await store.create('Persisted', { id: chatId, engineId: CODEX_ENGINE })

    const firstQueue = launchQueue()
    const firstHost = hostIn(directory, store)
    const first = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, firstHost, {
      endpoint,
      launch: firstQueue.launch(firstHost)
    })
    const firstTurn = first.completeTurn(requestFor([{ role: 'user', content: 'first question' }], chatId))
    finishChild(
      await firstQueue.next(0),
      '{"thread_id":"thread-1"}\n{"type":"item.completed","item":{"type":"agent_message","text":"first answer"}}\n',
      0
    )
    await firstTurn
    assert.equal(firstQueue.launched[0]?.args.includes('resume'), false)
    assert.deepEqual(JSON.parse(readFileSync(sidecar(directory, chatId), 'utf8')), {
      version: 1,
      sessions: { [CODEX_ENGINE]: 'thread-1' }
    })

    // A fresh runner has no in-memory map entry: without this deletion the process-global cache
    // would hide whether the sidecar was actually read back.
    forgetCliSession(CODEX_ENGINE, chatId)
    const reopened = new ChatSessionStore({ directory, cwd: directory })
    assert.equal((await reopened.list()).length, 1, 'the sidecar directory is not listed as another chat')
    assert.deepEqual((await reopened.migrateLegacy()).failed, [], 'the sidecar is not mistaken for a legacy chat')
    const secondQueue = launchQueue()
    const secondHost = hostIn(directory, reopened)
    const second = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, secondHost, {
      endpoint,
      launch: secondQueue.launch(secondHost)
    })
    const secondTurn = second.completeTurn(
      requestFor(
        [
          { role: 'user', content: 'first question' },
          { role: 'assistant', content: 'first answer' },
          { role: 'user', content: 'second question' }
        ],
        chatId
      )
    )
    const resumedChild = await secondQueue.next(0)
    const resumedArgs = secondQueue.launched[0]!
    assert.ok(resumedArgs.args.includes('resume') && resumedArgs.args.includes('thread-1'), 'a fresh process resumes the persisted thread')
    assert.equal(resumedChild.stdinText(), 'second question', 'a resumed runner receives only the newest user turn')
    finishChild(resumedChild, '{"type":"item.completed","item":{"type":"agent_message","text":"second answer"}}\n', 0)
    assert.equal((await secondTurn).content, 'second answer')
  })
})

test('a Claude session id persists and resumes with --resume instead of --session-id', async () => {
  await withTemp(async (directory) => {
    const chatId = '22222222-2222-4222-8222-222222222222'
    const store = new ChatSessionStore({ directory, cwd: directory })
    await store.create('Claude persisted', { id: chatId, engineId: CLAUDE_ENGINE })

    const firstQueue = launchQueue()
    const firstHost = hostIn(directory, store)
    const first = createCliEngine({ id: CLAUDE_ENGINE, command: 'claude', models: [] }, firstHost, {
      endpoint,
      launch: firstQueue.launch(firstHost)
    })
    const firstTurn = first.completeTurn(requestFor([{ role: 'user', content: 'claude first' }], chatId))
    finishChild(
      await firstQueue.next(0),
      '{"type":"system","session_id":"claude-sess-1"}\n{"type":"result","result":"claude answer"}\n',
      0
    )
    await firstTurn
    assert.equal(store.nativeSession(chatId, CLAUDE_ENGINE), 'claude-sess-1')
    assert.ok(firstQueue.launched[0]?.args.includes('--session-id'))

    forgetCliSession(CLAUDE_ENGINE, chatId)
    const secondQueue = launchQueue()
    const secondHost = hostIn(directory, new ChatSessionStore({ directory, cwd: directory }))
    const second = createCliEngine({ id: CLAUDE_ENGINE, command: 'claude', models: [] }, secondHost, {
      endpoint,
      launch: secondQueue.launch(secondHost)
    })
    const secondTurn = second.completeTurn(
      requestFor(
        [
          { role: 'user', content: 'claude first' },
          { role: 'assistant', content: 'claude answer' },
          { role: 'user', content: 'claude second' }
        ],
        chatId
      )
    )
    const child = await secondQueue.next(0)
    const args = secondQueue.launched[0]!.args
    assert.ok(args.includes('--resume') && args.includes('claude-sess-1'))
    assert.equal(args.includes('--session-id'), false)
    assert.equal(child.stdinText(), 'claude second')
    finishChild(child, '{"type":"result","result":"claude second answer"}\n', 0)
    assert.equal((await secondTurn).content, 'claude second answer')
  })
})

test('switching engines forgets the previous engine but keeps the new persisted session', async () => {
  await withTemp(async (directory) => {
    const chatId = '33333333-3333-4333-8333-333333333333'
    const store = new ChatSessionStore({ directory, cwd: directory })
    await store.create('Switch', { id: chatId })
    store.rememberNativeSession(chatId, CLAUDE_ENGINE, 'old-claude')
    store.rememberNativeSession(chatId, CODEX_ENGINE, 'kept-codex')

    forgetChatCliSessions([CLAUDE_ENGINE], chatId, nativeSessionsFor(store))
    assert.equal(store.nativeSession(chatId, CLAUDE_ENGINE), undefined)
    assert.equal(store.nativeSession(chatId, CODEX_ENGINE), 'kept-codex')
    store.forgetNativeSession(chatId, CODEX_ENGINE)
    assert.equal(existsSync(sidecar(directory, chatId)), false, 'an empty sidecar is removed instead of kept as residue')

    const queue = launchQueue()
    const host = hostIn(directory, store)
    const engine = createCliEngine({ id: CLAUDE_ENGINE, command: 'claude', models: [] }, host, {
      endpoint,
      launch: queue.launch(host)
    })
    const turn = engine.completeTurn(requestFor([{ role: 'user', content: 'after switch' }], chatId))
    const child = await queue.next(0)
    const args = queue.launched[0]!.args
    assert.equal(args.includes('--resume'), false)
    assert.ok(args.includes('--session-id'), 'the switched-to engine starts a new native session')
    assert.match(child.stdinText(), /USER:\nafter switch/, 'and receives the full transcript')
    finishChild(child, '{"type":"system","session_id":"new-claude"}\n{"type":"result","result":"ok"}\n', 0)
    await turn
  })
})

test('deleting a chat removes its persisted sessions so a recreated chat starts fresh', async () => {
  await withTemp(async (directory) => {
    const chatId = '44444444-4444-4444-8444-444444444444'
    const store = new ChatSessionStore({ directory, cwd: directory })
    await store.create('Delete me', { id: chatId })
    store.rememberNativeSession(chatId, CODEX_ENGINE, 'thread-deleted')
    assert.equal(store.delete(chatId), true)
    assert.equal(existsSync(sidecar(directory, chatId)), false)
    assert.equal(store.nativeSession(chatId, CODEX_ENGINE), undefined)

    await store.create('Recreated', { id: chatId })
    const queue = launchQueue()
    const host = hostIn(directory, store)
    const engine = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, host, {
      endpoint,
      launch: queue.launch(host)
    })
    const turn = engine.completeTurn(
      requestFor([{ role: 'user', content: 'previous words' }, { role: 'assistant', content: 'old answer' }, { role: 'user', content: 'new words' }], chatId)
    )
    const child = await queue.next(0)
    assert.equal(queue.launched[0]?.args.includes('resume'), false)
    assert.match(child.stdinText(), /USER:\nprevious words[\s\S]*USER:\nnew words/)
    finishChild(child, '{"type":"item.completed","item":{"type":"agent_message","text":"fresh"}}\n', 0)
    assert.equal((await turn).content, 'fresh')
  })
})

test('a pruned persisted session retries once with the full transcript and replaces the mapping', async () => {
  await withTemp(async (directory) => {
    const chatId = '55555555-5555-4555-8555-555555555555'
    const store = new ChatSessionStore({ directory, cwd: directory })
    await store.create('Pruned', { id: chatId })
    store.rememberNativeSession(chatId, CODEX_ENGINE, 'thread-old')
    forgetCliSession(CODEX_ENGINE, chatId)

    const queue = launchQueue()
    const host = hostIn(directory, store)
    const engine = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, host, {
      endpoint,
      launch: queue.launch(host)
    })
    const turn = engine.completeTurn(
      requestFor(
        [
          { role: 'user', content: 'first' },
          { role: 'assistant', content: 'answer' },
          { role: 'user', content: 'second' }
        ],
        chatId
      )
    )
    const staleChild = await queue.next(0)
    assert.ok(queue.launched[0]?.args.includes('thread-old'))
    finishChild(staleChild, '', 1, 'No conversation found with id thread-old')

    const retryChild = await queue.next(1)
    const retryArgs = queue.launched[1]!.args
    assert.equal(retryArgs.includes('resume'), false, 'a missing native session falls back to a fresh session')
    assert.match(retryChild.stdinText(), /USER:\nfirst[\s\S]*ASSISTANT:\nanswer[\s\S]*USER:\nsecond/, 'the fallback gets the full transcript')
    finishChild(
      retryChild,
      '{"thread_id":"thread-new"}\n{"type":"item.completed","item":{"type":"agent_message","text":"recovered"}}\n',
      0
    )
    assert.equal((await turn).content, 'recovered')
    assert.equal(store.nativeSession(chatId, CODEX_ENGINE), 'thread-new')

    forgetCliSession(CODEX_ENGINE, chatId)
    const nextQueue = launchQueue()
    const nextHost = hostIn(directory, new ChatSessionStore({ directory, cwd: directory }))
    const next = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, nextHost, {
      endpoint,
      launch: nextQueue.launch(nextHost)
    })
    const nextTurn = next.completeTurn(
      requestFor(
        [
          { role: 'user', content: 'first' },
          { role: 'assistant', content: 'answer' },
          { role: 'user', content: 'second' },
          { role: 'assistant', content: 'recovered' },
          { role: 'user', content: 'third' }
        ],
        chatId
      )
    )
    const nextChild = await nextQueue.next(0)
    assert.ok(nextQueue.launched[0]?.args.includes('resume') && nextQueue.launched[0]?.args.includes('thread-new'))
    finishChild(nextChild, '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n', 0)
    await nextTurn
  })
})

test('old chat records without a sidecar stay readable and start a fresh CLI session', async () => {
  await withTemp(async (directory) => {
    const chatId = '66666666-6666-4666-8666-666666666666'
    writeFileSync(
      join(directory, `${chatId}.json`),
      JSON.stringify({ version: 1, name: 'Old chat', createdAt: 1, updatedAt: 1, messages: [] }) + '\n',
      'utf8'
    )
    const store = new ChatSessionStore({ directory, cwd: directory })
    const loaded = await store.load(chatId)
    assert.equal(loaded?.readOnly, true)
    assert.equal(existsSync(sidecar(directory, chatId)), false)
    assert.equal(store.nativeSession(chatId, CODEX_ENGINE), undefined)

    // A non-chat conversation such as the skill writer's background slot must never gain a sidecar.
    const queue = launchQueue()
    const host = hostIn(directory, store)
    const engine = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, host, {
      endpoint,
      launch: queue.launch(host)
    })
    const turn = engine.completeTurn(requestFor([{ role: 'user', content: 'background' }], `skill-${chatId}`))
    finishChild(await queue.next(0), '{"thread_id":"skill-thread"}\n{"type":"item.completed","item":{"type":"agent_message","text":"bg"}}\n', 0)
    await turn
    assert.equal(existsSync(sidecar(directory, `skill-${chatId}`)), false)
    assert.equal(store.nativeSession(`skill-${chatId}`, CODEX_ENGINE), undefined)
  })
})

test('a sidecar with an optional missing sessions field is treated as empty', async () => {
  await withTemp(async (directory) => {
    const chatId = '77777777-7777-4777-8777-777777777777'
    const store = new ChatSessionStore({ directory, cwd: directory })
    await store.create('Missing field', { id: chatId })
    const file = sidecar(directory, chatId)
    mkdirSync(join(directory, 'native-sessions'), { recursive: true })
    writeFileSync(file, '{"version":1}\n', 'utf8')
    assert.equal(store.nativeSession(chatId, CODEX_ENGINE), undefined)
    store.rememberNativeSession(chatId, CODEX_ENGINE, 'fresh-thread')
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
      version: 1,
      sessions: { [CODEX_ENGINE]: 'fresh-thread' }
    })
  })
})

