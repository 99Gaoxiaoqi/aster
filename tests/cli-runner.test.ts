/**
 * @kind regression
 *
 * The CLI runner without a CLI installed: its process is a seam, so the tests drive the same code
 * that spawns `claude`/`codex` with byte streams a real child would produce.
 *
 * What is pinned here is what the review found unproven: the two wire formats parse, a missing
 * session falls back to a fresh transcript exactly once, stderr is part of the failure sentence, the
 * turn's tool allowlist is in force while the child runs, Stop ends the process tree and settles even
 * if `close` never comes, and a `.cmd` shim receives hostile arguments as data.
 */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import test from 'node:test'

import type { StoredWireMessage } from '../src/agent/chat-store'
import type { EngineTurnRequest } from '../src/agent/engine'
import type { CliEngineHost } from '../src/agent/engines/cli'
import {
  createCliEngine,
  forgetCliSession,
  launchPlan,
  windowsCommandLine
} from '../src/agent/engines/cli'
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

/** A launcher whose children are handed out as they are spawned - no polling sleeps. */
const launchQueue = () => {
  const children: FakeChild[] = []
  const launched: Array<{ command: string; args: readonly string[]; allowed: readonly string[] }> = []
  const waiters: Array<() => void> = []
  const launch = (host: CliEngineHost) => (command: string, args: readonly string[]) => {
    const child = fakeChild()
    children.push(child)
    launched.push({ command, args: [...args], allowed: host.allowedTools() })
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
  return { children, launched, launch, next }
}

const hostIn = (directory: string) => {
  let allowed: readonly string[] = []
  const host: CliEngineHost = {
    tools: [toolSpec],
    allowedTools: () => allowed,
    setAllowedTools: (names) => {
      allowed = [...names]
    },
    call: async () => ({ ok: true }),
    runtimeDirectory: directory,
    bridgePath: join(directory, 'bridge.js'),
    execPath: process.execPath,
    platform: 'linux'
  }
  return host
}

const endpoint = async () => ({ url: 'http://127.0.0.1:1', token: 'test', close: async () => undefined })

const requestFor = (
  history: readonly StoredWireMessage[],
  conversationId: string,
  signal: AbortSignal,
  onText: (delta: string) => void = () => undefined
): EngineTurnRequest => ({
  history,
  systemPrompt: 'System line one.\n\nSystem line two.',
  tools: [toolSpec],
  model: 'default',
  conversationId,
  effort: null,
  budgetTokens: 60_000,
  signal,
  onText
})

const withTemp = async (run: (directory: string) => Promise<void>): Promise<void> => {
  const directory = mkdtempSync(join(os.tmpdir(), 'aster-cli-runner-'))
  try {
    await run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('Claude stream-json: deltas stream, the result is the transcript text, and the allowlist is live', async () => {
  await withTemp(async (directory) => {
    const host = hostIn(directory)
    const queue = launchQueue()
    const engine = createCliEngine({ id: CLAUDE_ENGINE, command: 'claude', models: [] }, host, {
      endpoint,
      launch: queue.launch(host)
    })
    const deltas: string[] = []
    const turn = engine.completeTurn(
      requestFor([{ role: 'user', content: 'hi' }], 'c1', new AbortController().signal, (delta) => deltas.push(delta))
    )
    const child = await queue.next(0)
    finishChild(
      child,
      [
        '{"type":"system","session_id":"sess-1"}',
        '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}}',
        '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}}',
        '{"type":"result","result":"Hello"}'
      ].join('\n'),
      0
    )
    const result = await turn
    assert.deepEqual(deltas, ['Hel', 'lo'])
    assert.equal(result.content, 'Hello')
    assert.deepEqual(queue.launched[0]?.allowed, ['read_tab'], 'the endpoint allowlist is open for the turn')
    assert.deepEqual(host.allowedTools(), [], 'and closed again when the turn ends')
    const args = queue.launched[0]!.args
    const promptFile = args[args.indexOf('--append-system-prompt-file') + 1]!
    assert.match(
      readFileSync(promptFile, 'utf8'),
      /System line one\.\n\nSystem line two\./,
      'a multi-line system prompt travels through a file, not a command line'
    )
    assert.equal(child.stdinText(), 'USER:\nhi', 'the first turn gets the transcript form, over stdin')
  })
})

test('Codex JSON events parse, and the prompt goes over stdin with `-` in argv', async () => {
  await withTemp(async (directory) => {
    const host = hostIn(directory)
    const queue = launchQueue()
    const engine = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, host, {
      endpoint,
      launch: queue.launch(host)
    })
    const turn = engine.completeTurn(
      requestFor([{ role: 'user', content: 'first line\nsecond line' }], 'c2', new AbortController().signal)
    )
    const child = await queue.next(0)
    finishChild(child, '{"type":"item.completed","item":{"type":"agent_message","text":"from codex"}}\n', 0)
    const result = await turn
    assert.equal(result.content, 'from codex')
    assert.equal(queue.launched[0]?.args.at(-1), '-', 'the positional prompt marker, never the prompt text')
    assert.equal(child.stdinText(), 'USER:\nfirst line\nsecond line', 'newlines survive over stdin')
  })
})

test('a missing session is retried once with a fresh session and the whole transcript', async () => {
  await withTemp(async (directory) => {
    const host = hostIn(directory)
    const queue = launchQueue()
    const engine = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, host, {
      endpoint,
      launch: queue.launch(host)
    })
    const first = engine.completeTurn(
      requestFor([{ role: 'user', content: 'first question' }], 'c3', new AbortController().signal)
    )
    const firstChild = await queue.next(0)
    finishChild(
      firstChild,
      ['{"thread_id":"thread-1"}', '{"type":"item.completed","item":{"type":"agent_message","text":"first answer"}}'].join('\n'),
      0
    )
    assert.equal((await first).content, 'first answer')
    assert.ok(queue.launched[0]?.args.includes('thread-1') === false, 'a first turn does not resume')

    const history: StoredWireMessage[] = [
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'second question' }
    ]
    const second = engine.completeTurn(requestFor(history, 'c3', new AbortController().signal))
    const resumeChild = await queue.next(1)
    assert.ok(queue.launched[1]?.args.includes('resume') && queue.launched[1]?.args.includes('thread-1'), 'it resumes the stored thread')
    finishChild(resumeChild, '', 1, 'No conversation found with id thread-1')

    const retryChild = await queue.next(2)
    const retryArgs = queue.launched[2]!
    assert.equal(retryArgs.args.includes('resume'), false, 'the retry starts a new session')
    assert.equal(retryArgs.args.at(-1), '-')
    assert.match(retryChild.stdinText(), /USER:\nfirst question[\s\S]*USER:\nsecond question/, 'the retry is fed the whole transcript')
    finishChild(
      retryChild,
      '{"thread_id":"thread-2"}\n{"type":"item.completed","item":{"type":"agent_message","text":"second answer"}}\n',
      0
    )
    assert.equal((await second).content, 'second answer')
  })
})

test('forgetting a session makes the next turn start fresh instead of resuming', async () => {
  await withTemp(async (directory) => {
    const host = hostIn(directory)
    const queue = launchQueue()
    const engine = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, host, {
      endpoint,
      launch: queue.launch(host)
    })
    const first = engine.completeTurn(requestFor([{ role: 'user', content: 'one' }], 'c4', new AbortController().signal))
    finishChild(await queue.next(0), '{"thread_id":"t4"}\n{"type":"item.completed","item":{"type":"agent_message","text":"a"}}\n', 0)
    await first
    forgetCliSession(CODEX_ENGINE, 'c4')

    const second = engine.completeTurn(requestFor([{ role: 'user', content: 'one' }], 'c4', new AbortController().signal))
    const child = await queue.next(1)
    assert.equal(queue.launched[1]?.args.includes('resume'), false, 'a forgotten session is not resumed')
    finishChild(child, '{"thread_id":"t4b"}\n{"type":"item.completed","item":{"type":"agent_message","text":"b"}}\n', 0)
    assert.equal((await second).content, 'b')
  })
})

test('stderr is part of the failure sentence, not swallowed by the exit code', async () => {
  await withTemp(async (directory) => {
    const host = hostIn(directory)
    const queue = launchQueue()
    const engine = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, host, {
      endpoint,
      launch: queue.launch(host)
    })
    const turn = engine.completeTurn(requestFor([{ role: 'user', content: 'x' }], 'c5', new AbortController().signal))
    finishChild(await queue.next(0), '', 1, 'authentication failed: missing API key')
    await assert.rejects(turn, /authentication failed: missing API key/)
  })
})

test('Stop terminates the tree, rejects promptly, and settles even when close never fires', async () => {
  await withTemp(async (directory) => {
    const host = hostIn(directory)
    const queue = launchQueue()
    const terminated: ChildProcess[] = []
    const engine = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, host, {
      endpoint,
      launch: queue.launch(host),
      terminate: (child) => terminated.push(child),
      forceTerminate: () => undefined,
      // This is the one test that exercises the give-up timer itself: a child that ignores the kill
      // and never closes is exactly what the timer exists for, so the duration is real, and short.
      abortGraceMs: 5,
      abortGiveUpMs: 40
    })
    const controller = new AbortController()
    const turn = engine.completeTurn(requestFor([{ role: 'user', content: 'long task' }], 'c6', controller.signal))
    await queue.next(0)
    controller.abort()
    await assert.rejects(turn, /Stopped by the user/)
    assert.equal(terminated.length, 1, 'the process tree is terminated, not only the child handle')
    assert.deepEqual(host.allowedTools(), [], 'an abandoned turn cannot leave its tools open')
  })
})

test('Windows .cmd: hostile text is one argument, and no shell metacharacter escapes', { skip: process.platform !== 'win32' }, async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'aster cmd '))
  try {
    const shim = join(root, 'fake.cmd')
    writeFileSync(
      shim,
      ['@ECHO off', `"${process.execPath}" "%~dp0argprinter.js" "%~dp0out.json" %*`, ''].join('\r\n')
    )
    writeFileSync(
      join(root, 'argprinter.js'),
      "require('fs').writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)))\n"
    )
    const hostile = 'hello "quoted" & echo INJECTED > pwned.txt %PATH% ^ ! (x) | <y> 恶意'
    const plan = launchPlan(shim, [hostile], 'win32')
    const child = spawn(plan.command, plan.args, {
      windowsVerbatimArguments: plan.windowsVerbatimArguments,
      windowsHide: true
    })
    const closed = Promise.withResolvers<number | null>()
    child.on('close', closed.resolve)
    const exitCode = await closed.promise
    assert.equal(exitCode, 0)
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'out.json'), 'utf8')), [hostile])
    assert.equal(existsSync(join(root, 'pwned.txt')), false, 'the prompt did not become a second command')
    assert.match(windowsCommandLine(shim, [hostile]), /\^&/, 'shell metacharacters are caret-escaped')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an image-bearing turn is refused before a CLI process starts', async () => {
  await withTemp(async (directory) => {
    const host = hostIn(directory)
    const queue = launchQueue()
    let endpointCalls = 0
    const engine = createCliEngine({ id: CODEX_ENGINE, command: 'codex', models: [] }, host, {
      endpoint: async () => {
        endpointCalls += 1
        return endpoint()
      },
      launch: queue.launch(host)
    })
    const history: StoredWireMessage[] = [
      {
        role: 'user',
        content: 'what is in this picture?',
        images: [{ mediaType: 'image/png', data: 'AAAA' }]
      }
    ]
    await assert.rejects(
      engine.completeTurn(requestFor(history, 'img-1', new AbortController().signal)),
      /does not support image input/
    )
    assert.equal(queue.children.length, 0, 'no child process was spawned')
    assert.equal(endpointCalls, 0, 'the tool endpoint was not even started')
  })
})
