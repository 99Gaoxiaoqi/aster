/**
 * @kind regression
 *
 * #205 collapsed the sixteen-line "a different conversation is on screen now" ritual - empty the queue,
 * clear the error, forget the negotiated effort, forget the stop reason - into one call that all four chat
 * switches make. Sixteen lines copied four times differ only in their order, so the change is arithmetic;
 * what it can still break is *which* of the four values a switch clears. This file drives the four entry
 * points through the real RPC surface (a fake parent port, the fixture \`agent-loop-live\` and
 * \`agent-status-retry\` use) and reads the four values back off \`currentState()\`.
 *
 * What it can and cannot see, stated rather than implied:
 *
 *   the four switches   driven for real: chatNew / chatOpen / chatDelete / chatBranch
 *   the error field     driven for real (a failing provider), then cleared by a switch
 *   queue + stop reason driven for real (a second prompt queued behind a run, then Stop)
 *   effortAdjusted      driven for real when the pi runtime registers in this environment; otherwise the
 *                       assertion below fails with the reason instead of passing over the gap
 *
 * #208 moved the same stop reason behind three named exits. The four switches still exercise the conversation
 * exit; this file also drives a new run (the run-start exit) and `stopSkillRuns` when it stops nothing (the
 * removal exit), so all three exits are seen through the RPC surface rather than only counted in source text.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

type AnyMessage = Record<string, unknown>
type State = {
  status?: string
  error?: string
  runStopReason?: string
  effortAdjusted?: boolean
  queue?: Array<{ id?: string; text?: string }>
  chatId?: string
  chatName?: string
  engineId?: string
  effort?: string
  messages?: Array<{ id?: string; role?: string; text?: string }>
  engines?: Array<{ id?: string; state?: string; models?: Array<{ id?: string; effortLevels?: string[] }> }>
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('#236 chat switches preserve each chat runtime, and fresh chats start clean', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-reset-'))
  const chats = path.join(root, 'chats')
  const skills = path.join(root, 'skills')
  mkdirSync(chats, { recursive: true })
  mkdirSync(skills, { recursive: true })

  let mode: 'ok' | 'fail' = 'ok'
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const url = request.url ?? ''
      if (url.endsWith('/models')) {
        // The declared levels are what let a request for 'xhigh' be *adjusted* to 'low' - the pi engine
        // falls back to its own list when nothing is declared, and its own list contains 'xhigh'.
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data: [{ id: 'fake-model', effort_levels: ['low'] }] }))
        return
      }
      if (mode === 'fail') {
        // Non-retryable, so auto retry does not turn this deliberate failure into a recovery.
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'the fixture refuses', type: 'invalid_request_error' } }))
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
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
      response.write(chunk({ role: 'assistant', content: 'working' }, null))
      // Held open long enough that the test can queue a second prompt and press Stop while the run owns
      // the session; finish_reason keeps the pi engine's parser satisfied when it is left to complete.
      setTimeout(() => {
        response.write(chunk({ content: ' on it' }, null))
        response.write(chunk({}, 'stop'))
        response.write('data: [DONE]' + NL + NL)
        response.end()
      }, 250)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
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

  try {
    ;(process as unknown as { parentPort: unknown }).parentPort = port
    await import('../src/agent/index.js')

    let nextId = 1
    const send = async (method: string, params?: unknown): Promise<AnyMessage> => {
      const id = nextId++
      deliver?.({ type: 'call', id, method, params })
      for (let waited = 0; waited < 8000; waited += 20) {
        const answer = posted.find((entry) => entry.type === 'result' && entry.id === id)
        if (answer !== undefined) return answer
        await wait(20)
      }
      throw new Error('no result for call ' + method)
    }
    const state = async (): Promise<State> => {
      const answer = await send('state')
      const outcome = answer.outcome as { ok?: boolean; result?: State; error?: string }
      assert.equal(outcome.ok, true, 'state must answer: ' + String(outcome.error))
      return outcome.result as State
    }
    const until = async (predicate: (s: State) => boolean, what: string): Promise<State> => {
      for (let waited = 0; waited < 4000; waited += 20) {
        const now = await state()
        if (predicate(now)) return now
        await wait(20)
      }
      assert.fail('timed out waiting for ' + what)
    }

    await send('configure', {
      provider: {
        baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
        apiKey: 'test-key',
        model: 'fake-model',
        protocol: 'openai-chat',
        supportsImages: false
      },
      skillsDirectory: skills,
      chatsDirectory: chats
    })
    // Force the discovery pass so the declared effort levels are in the catalogue before any run.
    await send('refreshEngines').catch(() => undefined)

    /** A run in flight, a second prompt queued behind it, then a stop that records its reason. */
    const prepareStopWithQueue = async (): Promise<State> => {
      mode = 'ok'
      await send('prompt', { text: 'first' })
      await until((s) => s.status === 'running', 'the first run to start')
      await send('prompt', { text: 'second' })
      const queued = await until((s) => (s.queue?.length ?? 0) > 0, 'the second prompt to be queued')
      // The precondition is asserted, not assumed: with an empty queue every "the switch cleared it"
      // assertion below would pass for the wrong reason.
      assert.equal(queued.queue?.length, 1, 'one prompt is waiting behind the running one')
      await send('stop')
      return until((s) => s.status === 'idle', 'the stop to settle')
    }
    /** One stopped run with nothing queued behind it, for the run-start and removal exits. */
    const prepareStop = async (): Promise<State> => {
      mode = 'ok'
      await send('prompt', { text: 'stop before the next lifecycle step' })
      await until((s) => s.status === 'running', 'the run to start')
      await send('stop')
      return until((s) => s.status === 'idle', 'the stop to settle')
    }
    const expectFresh = (entry: string, after: State): void => {
      assert.equal(after.queue?.length ?? 0, 0, entry + ' must clear the queue')
      assert.equal(after.error, undefined, entry + ' must clear the error')
      assert.equal(after.effortAdjusted, undefined, entry + ' must clear the negotiated-effort flag')
      assert.equal(after.runStopReason, undefined, entry + ' must clear the stop reason')
    }

    // ---- #236: each chat keeps its own queue/stop reason; a new or branched chat starts clean ----
    const prepared = await prepareStopWithQueue()
    assert.equal(prepared.runStopReason, 'user', 'the fixture produces a stop reason for the chat to keep')
    assert.equal(prepared.queue?.length, 1, 'the stopped chat keeps its own queued message')
    const firstChat = prepared.chatId as string
    const newChatState = await send('chatNew').then((answer) => (answer.outcome as { result?: State }).result as State)
    expectFresh('chatNew', newChatState)
    assert.notEqual(newChatState.chatId, firstChat, 'chatNew opens a different conversation')

    // Run and stop on the new chat too, so both conversations have their own queue and reason.
    const preparedAgain = await prepareStopWithQueue()
    assert.equal(preparedAgain.runStopReason, 'user', 'the second fixture run must also be stopped')
    const secondChat = preparedAgain.chatId as string
    assert.notEqual(secondChat, firstChat)

    const backToFirst = await send('chatOpen', { id: firstChat }).then((answer) => (answer.outcome as { result?: State }).result as State)
    assert.equal(backToFirst.chatId, firstChat, 'chatOpen selects the requested chat')
    assert.equal(backToFirst.queue?.length, 1, 'switching back restores the chat own queue')
    assert.equal(backToFirst.runStopReason, 'user', 'switching back restores the chat own stop reason')
    assert.equal(backToFirst.error, undefined, 'the other chat had no error')
    assert.equal(backToFirst.effortAdjusted, undefined, 'the other chat had no negotiated effort')

    const backToSecond = await send('chatOpen', { id: secondChat }).then((answer) => (answer.outcome as { result?: State }).result as State)
    assert.equal(backToSecond.chatId, secondChat, 'chatOpen switches to the second chat')
    assert.equal(backToSecond.queue?.length, 1, 'the second chat keeps its own queue across a switch')
    assert.equal(backToSecond.runStopReason, 'user', 'the second chat keeps its own stop reason')

    // Deleting the open chat adopts the remaining chat's runtime instead of clearing its state.
    const afterDelete = await send('chatDelete', { id: secondChat }).then((answer) => (answer.outcome as { result?: State }).result as State)
    assert.equal(afterDelete.chatId, firstChat, 'deleting the open chat falls back to the remaining chat')
    assert.equal(afterDelete.queue?.length, 1, 'the remaining chat keeps its queued message')
    assert.equal(afterDelete.runStopReason, 'user', 'the remaining chat keeps its stop reason')

    const branchFrom = (afterDelete.messages ?? []).filter((message) => message.role === 'assistant').at(-1)
    assert.ok(branchFrom?.id !== undefined, 'the stopped run left a reply to branch from')
    const branched = await send('chatBranch', { messageId: branchFrom.id }).then((answer) => (answer.outcome as { result?: State }).result as State)
    expectFresh('chatBranch', branched)

    // ---- the two run-lifecycle exits that are not chat switches ----
    const beforeRunStart = await prepareStop()
    assert.equal(beforeRunStart.runStopReason, 'user', 'the fixture produces a reason for the next run to clear')
    await send('prompt', { text: 'the next run owns a fresh reason' })
    const startedWithFreshReason = await until((s) => s.status === 'running', 'the next run to start')
    assert.equal(startedWithFreshReason.runStopReason, undefined, 'a new run must not inherit the previous run reason')
    await send('stop')
    const stoppedAgain = await until((s) => s.status === 'idle', 'the second run to settle')
    assert.equal(stoppedAgain.runStopReason, 'user', 'the second stop records its own reason before the removal exit')
    const removal = await send('stopSkillRuns', { name: 'not-running' })
    const removalOutcome = removal.outcome as { ok?: boolean; result?: string; error?: string }
    assert.equal(removalOutcome.ok, true, 'stopSkillRuns must answer: ' + String(removalOutcome.error))
    assert.equal(removalOutcome.result, 'nothing', 'the fixture removal really took the stops-nothing branch')
    assert.equal((await state()).runStopReason, undefined, 'a removal that stops nothing must clear the stale reason')

    // ---- the error field stays on the failing chat; a fresh chat is clean ----
    const failingChat = (await state()).chatId as string
    mode = 'fail'
    await send('prompt', { text: 'this one fails' })
    const failed = await until((s) => s.status === 'error' && s.error !== undefined, 'the failing run to record its error')
    assert.equal(failed.runStopReason, undefined, 'a failure is not a stop')
    expectFresh('chatNew (after a failed run)', await send('chatNew').then((answer) => (answer.outcome as { result?: State }).result as State))
    const backToFailed = await send('chatOpen', { id: failingChat }).then((answer) => (answer.outcome as { result?: State }).result as State)
    assert.equal(backToFailed.status, 'error', 'switching back restores the failed chat status')
    assert.ok(backToFailed.error !== undefined, 'switching back restores the failed chat error')

    // ---- effortAdjusted: a run negotiated down from 'xhigh' to the declared 'low' ----
    mode = 'ok'
    const engines = (await state()).engines ?? []
    const pi = engines.find((engine) => engine.id === 'pi')
    assert.ok(pi !== undefined && pi.state === 'ready', 'the pi engine must be ready for this fixture (got ' + JSON.stringify(pi) + ')')
    const levels = pi.models?.find((model) => model.id === 'fake-model')?.effortLevels ?? []
    assert.ok(levels.includes('low'), 'the /models answer must have declared the level list, got ' + JSON.stringify(levels))
    await send('switchEngine', { engineId: 'pi', model: 'fake-model', effort: 'xhigh' })
    await send('prompt', { text: 'run at xhigh' })
    const adjusted = await until((s) => s.status === 'idle' && s.effortAdjusted === true, 'the run to report a negotiated-down effort')
    assert.equal(adjusted.effort, 'xhigh', 'the stored request stays what the person asked for')
    expectFresh('chatNew (after an adjusted run)', await send('chatNew').then((answer) => (answer.outcome as { result?: State }).result as State))
  } finally {
    server.close()
  }
})
