/**
 * @kind experiment
 *
 * A run that failed, and then a person trying again.
 *
 * `#190` reasoned that `error -> running` is an edge the code takes: `beginPrompt` refuses only while a run
 * is in progress, so the next prompt after a failure calls `startPrompt` straight out of `error` (:562 guard,
 * :610 write). That was a reading of source text, and `#193`'s table refuses every edge that cannot be
 * witnessed - so this file is the witness.
 *
 * Measured before it existed: with `error: ['idle']` in the door's table - i.e. refusing the retry - the only
 * test that reddened was the door's own table test. Nothing in 379 files had ever tried a second prompt after
 * a failed one. A guard for an edge nobody exercises is the shape this repository keeps paying for.
 *
 * The fixture is `agent-loop-live.test.ts`'s, cut down: a fake parent port stands where the main process goes,
 * and a local server stands where the model does. Round one is an HTTP failure; round two is an ordinary
 * reply. Nothing about the browser is involved, so no browser call is faked.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

type AnyMessage = Record<string, unknown>

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('a prompt after a failed run starts from the error state instead of being refused', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-retry-'))
  const chats = path.join(root, 'chats')
  const skills = path.join(root, 'skills')
  mkdirSync(chats, { recursive: true })
  mkdirSync(skills, { recursive: true })

  let round = 0
  const requestBodies: AnyMessage[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const url = request.url ?? ''
      if (url.endsWith('/models')) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data: [{ id: 'fake-model' }] }))
        return
      }
      requestBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as AnyMessage)
      round += 1
      if (round === 1) {
        // A provider that answers badly, not a stream the agent has to parse: the run has to end in `error`
        // through its own catch, which is the state this test needs to start the retry from.
        response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'the fake provider is down', type: 'server_error' } }))
        return
      }
      const NL = String.fromCharCode(10)
      const chunk = (delta: AnyMessage, finish: string | null): string =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-1',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fake-model',
          choices: [{ index: 0, delta, finish_reason: finish }]
        }) +
        NL + NL
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(chunk({ role: 'assistant', content: 'second time works' }, null))
      response.write(chunk({}, 'stop'))
      response.write('data: [DONE]' + NL + NL)
      response.end()
    })
  })
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  assert.ok(address && typeof address === 'object')

  const posted: AnyMessage[] = []
  let deliver: ((message: AnyMessage) => void) | undefined
  const port = {
    on(_event: string, handler: (event: { data: unknown }) => void): void {
      deliver = (message: AnyMessage) => handler({ data: message })
    },
    postMessage(message: AnyMessage): void {
      posted.push(message)
    }
  }

  const statesFrom = (index: number): Array<{ status?: string; error?: string; messages?: Array<{ role?: string; text?: string }> }> =>
    posted
      .slice(index)
      .filter((entry) => entry.type === 'event')
      .map((entry) => (entry.event as { type?: string; state?: { status?: string } }).state)
      .filter((state): state is { status?: string } => state !== undefined)

  try {
    ;(process as unknown as { parentPort: unknown }).parentPort = port
    await import('../src/agent/index.js')

    const send = async (message: AnyMessage, id: number): Promise<AnyMessage> => {
      deliver?.(message)
      for (let waited = 0; waited < 4000; waited += 20) {
        const answer = posted.find((entry) => entry.type === 'result' && entry.id === id)
        if (answer !== undefined) return answer
        await wait(20)
      }
      throw new Error(`no result for call ${String(message.method)}`)
    }

    await send(
      {
        type: 'call',
        id: 1,
        method: 'configure',
        params: {
          provider: {
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: 'test-key',
            model: 'fake-model',
            protocol: 'openai-chat',
            supportsImages: false
          },
          skillsDirectory: skills,
          chatsDirectory: chats
        }
      },
      1
    )

    const firstMark = posted.length
    const first = await send({ type: 'call', id: 2, method: 'prompt', params: { text: 'first try' } }, 2)
    assert.deepEqual(first.outcome, { ok: true, result: { accepted: true, queued: false } })
    let endedInError = false
    for (let waited = 0; waited < 8000 && !endedInError; waited += 25) {
      endedInError = statesFrom(firstMark).some((state) => state.status === 'error')
      if (!endedInError) await wait(25)
    }
    assert.ok(
      endedInError,
      `the first run must end in error, saw [${statesFrom(firstMark)
        .map((state) => state.status ?? '?')
        .join(' -> ')}] after ${requestBodies.length} model request(s)`
    )

    // The retry. This is the edge: `error` is the state the door has to allow a start out of, and if it does
    // not, the agent throws inside its own call and no state ever follows.
    const secondMark = posted.length
    const second = await send({ type: 'call', id: 3, method: 'prompt', params: { text: 'second try' } }, 3)
    assert.deepEqual(second.outcome, { ok: true, result: { accepted: true, queued: false } })
    let idle: { status?: string; messages?: Array<{ role?: string; text?: string }> } | undefined
    for (let waited = 0; waited < 8000 && idle === undefined; waited += 25) {
      idle = statesFrom(secondMark)
        .filter((state) => state.status === 'idle')
        .filter((state) => (state.messages ?? []).some((message) => message.role === 'user' && message.text === 'second try'))
        .pop()
      if (idle === undefined) await wait(25)
    }
    if (idle === undefined) {
      assert.fail(
        'the retry must reach idle: the agent ended as [' +
          statesFrom(secondMark)
            .map((state) => `${state.status ?? '?'}${state.error ? `(${state.error})` : ''}`)
            .join(' -> ') +
          ']'
      )
    }
    assert.ok(
      (idle.messages ?? []).some((message) => message.role === 'assistant' && message.text === 'second time works'),
      'the retried run carries the answer the provider gave on the second request'
    )
  } finally {
    server.close()
    await wait(300)
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // The chat store may still be writing; a leftover fixture directory is not this test's subject.
    }
  }
})
