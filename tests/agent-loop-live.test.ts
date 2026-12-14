/**
 * @kind experiment
 *
 * Does the agent loop actually run end to end? Segment by segment the answer was already yes in
 * source: panel -> `aster:agent:prompt` -> agent-host -> `prompt` -> beginPrompt -> run -> streamCompletion
 * -> engine.completeTurn -> toolCalls -> executeTool -> browserCall. What was NOT measurable is the loop
 * itself, because `src/agent/index.ts` throws without an Electron parent port and every existing test
 * that mentions the loop reads source text instead.
 *
 * So this file gives it a parent port. A fake port stands where the main process would: it answers
 * `{type:'browser'}` messages with `{type:'browserResult'}`. A local HTTP server stands where the model
 * would: round one answers with a tool call, round two answers with text. If the loop is real, we see the
 * tool call leave, our result come back, and a final idle state carrying the model's text.
 *
 * Scope: the browser is faked. This proves the agent's own loop (model -> tool -> model), not that
 * `list_tabs` reaches a real browser-manager tab.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

type AnyMessage = Record<string, unknown>

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/*
 * This file used to skip when it was compiled inside the repository, because that run failed with
 * "Stream ended without finish_reason". #171 measured the real cause: the fake provider emitted a stream
 * that only Aster's own parser accepts, so whenever the run could resolve `node_modules` (the OpenAI SDK
 * is a transitive dependency there) the pi engine registered and rejected it. The fixture now emits
 * the chunks a real provider does, `finish_reason` included, so both engines finish the turn and the
 * difference between an inside and an outside compile is gone - the skip went with it.
 */
test('a prompt drives the real agent loop: model -> tool -> browser -> model -> idle', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-loop-'))
  const chats = path.join(root, 'chats')
  const skills = path.join(root, 'skills')
  mkdirSync(chats, { recursive: true })
  mkdirSync(skills, { recursive: true })

  let round = 0
  const bodies: AnyMessage[] = []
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
      bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as AnyMessage)
      round += 1
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      // The stream is a real provider's, not a shape only Aster's own parser accepts: every chunk carries
      // the envelope (`id` / `object` / `created` / `model`), and the last chunk carries a
      // `finish_reason`. Without that field the pi engine - reached whenever the run can resolve
      // `node_modules`, because the OpenAI SDK is a transitive dependency there - ends the turn with
      // "Stream ended without finish_reason" (#171). This was a fixture that had drifted from the thing it
      // stands for, not a product defect (#44).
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
      if (round === 1) {
        response.write(
          chunk(
            {
              role: 'assistant',
              tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'list_tabs', arguments: '{}' } }]
            },
            null
          )
        )
        response.write(chunk({}, 'tool_calls'))
      } else {
        response.write(chunk({ role: 'assistant', content: 'two tabs are open' }, null))
        response.write(chunk({}, 'stop'))
      }
      response.write('data: [DONE]' + NL + NL)

      response.end()
    })
  })
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  assert.ok(address && typeof address === 'object')

  const seen: AnyMessage[] = []
  const posted: AnyMessage[] = []
  const port = {
    on(_event: string, handler: (event: { data: unknown }) => void): void {
      deliver = (message: AnyMessage) => handler({ data: message })
    },
    postMessage(message: AnyMessage): void {
      posted.push(message)
      // Answer the agent's browser calls the way the main process would.
      if (message.type === 'browser') {
        const id = message.id as number
        setTimeout(() => {
          deliver?.({
            type: 'browserResult',
            id,
            outcome: {
              ok: true,
              result: [
                { id: 1, title: 'one', url: 'https://one.example/' },
                { id: 2, title: 'two', url: 'https://two.example/' }
              ]
            }
          })
        }, 0)
      }
    }
  }
  let deliver: ((message: AnyMessage) => void) | undefined

  try {
    // The one line that makes the loop testable: a parent port the module can bind to.
    ;(process as unknown as { parentPort: unknown }).parentPort = port
    const agent = (await import('../src/agent/index.js')) as unknown as {
      receive?: unknown
    }
    void agent

    const send = async (message: AnyMessage, id: number): Promise<AnyMessage> => {
      deliver?.(message)
      // The agent answers each call with `{type:'result', id}`.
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

    const prompt = await send({ type: 'call', id: 2, method: 'prompt', params: { text: 'how many tabs?' } }, 2)
    assert.deepEqual(prompt.outcome, { ok: true, result: { accepted: true, queued: false } })

    // The loop ends on its own: wait for an idle state that carries the assistant text.
    // `configure` itself emits an idle state, so the search starts from the number of events seen when the
    // prompt was accepted - otherwise the first idle wins and the assertions read an empty transcript.
    const markFrom = posted.length
    let idle: AnyMessage | undefined
    for (let waited = 0; waited < 8000; waited += 25) {
      idle = posted
        .slice(markFrom)
        .filter((entry) => entry.type === 'event')
        .map((entry) => entry.event as { type?: string; state?: { status?: string; messages?: Array<{ role?: string; text?: string }> } })
        .filter((event) => event.type === 'agent' && event.state?.status === 'idle')
        .filter((event) =>
          (event.state?.messages ?? []).some((message) => message.role === 'user' && message.text === 'how many tabs?')
        )
        .pop()
      if (idle !== undefined) break
      await wait(25)
    }
    // A missing idle state and a crashed run look identical in the assertion below, and the first person to
    // read the generic message reached for "the window is too short". Print the terminal state, the number of
    // model requests and whether the tool call ever happened, so the next reader sees the cause, not a symptom.
    if (idle === undefined) {
      const agentStates = posted
        .slice(markFrom)
        .filter((entry) => entry.type === 'event')
        .map((entry) => entry.event as { type?: string; state?: { status?: string; error?: string } })
        .filter((event) => event.type === 'agent')
        .map((event) => `${event.state?.status ?? '?'}${event.state?.error ? `(${event.state.error})` : ''}`)
      const browserCalls = posted.filter((entry) => entry.type === 'browser').length
      assert.fail(
        'the loop must reach an idle state: ' +
          `the agent ended as [${agentStates.join(' -> ') || 'no agent event'}] after ` +
          `${bodies.length} model request(s) and ${browserCalls} browser call(s)`
      )
    }
    assert.ok(idle !== undefined, 'the loop must reach an idle state')

    const state = idle as unknown as { state: { messages: Array<{ role?: string; text?: string; toolName?: string }> } }
    const toolMessages = state.state.messages.filter((message) => message.role === 'tool')
    const assistant = state.state.messages.filter(
      (message) => message.role === 'assistant' && (message.text ?? '').includes('two tabs')
    )
    assert.equal(toolMessages.length, 1, 'one tool message, from the call the model asked for')
    assert.equal(toolMessages[0]?.toolName, 'list_tabs')
    assert.equal(assistant.length, 1, "the model's second-round text reached the transcript")

    // And the tool result we sent is what the model saw on round two.
    const browserCall = posted.find((entry) => entry.type === 'browser')
    assert.equal(browserCall?.method, 'list_tabs')
    const secondBody = JSON.stringify(bodies[1] ?? {})
    assert.ok(
      secondBody.includes('https://one.example/'),
      'round two must carry the tool result the fake browser returned'
    )
    void seen
  } finally {
    server.close()
    // The agent keeps writing its chat file for a moment after the last state (`persistChat` is fire-and-forget
    // in places). Deleting the directory under it produced an ENOENT as an unhandled rejection, which accuses
    // the code rather than the cleanup, so the directory is left for the OS temp cleanup.
  }
})
