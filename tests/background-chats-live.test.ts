/**
 * @kind regression
 *
 * #236 background conversations: a running reply must not lock the chat list, and each conversation's
 * stream, queue, stop and errors must stay its own.
 *
 * This drives the real agent process through its parent port (the fixture `agent-loop-live` uses) and a
 * fake OpenAI server whose responses are held open until the test releases them. It checks:
 *   - chat A keeps streaming to its own record while chat B runs and while the user switches away;
 *   - switching back shows A's live running state, and B's running state is still there after a switch;
 *   - a queued message in A continues in A after A's first reply finishes, without appearing in B;
 *   - Stop in A leaves B running; deleting a running background chat stops and removes only that chat.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

type AnyMessage = Record<string, unknown>
type State = {
  status?: string
  error?: string
  runStopReason?: string
  queue?: Array<{ text?: string }>
  chatId?: string
  chatName?: string
  messages?: Array<{ id?: string; role?: string; text?: string; status?: string }>
  engines?: Array<{ id?: string; state?: string }>
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('#236 background conversations stay isolated and keep streaming while another chat is open', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-bg-'))
  const chats = path.join(root, 'chats')
  const skills = path.join(root, 'skills')
  mkdirSync(chats, { recursive: true })
  mkdirSync(skills, { recursive: true })

  const TAGS = ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4'] as const
  const open = new Map<string, ServerResponse>()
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
      const body = Buffer.concat(chunks).toString('utf8')
      const parsed = JSON.parse(body) as { messages?: Array<{ role?: string; content?: unknown }> }
      const lastUser = [...(parsed.messages ?? [])].reverse().find((message) => message.role === 'user')
      const userText = typeof lastUser?.content === 'string'
        ? lastUser.content
        : JSON.stringify(lastUser?.content ?? '')
      const tag = TAGS.find((candidate) => userText.includes(candidate))
      assert.ok(tag !== undefined, 'every model request names the prompt tag in its latest user message: ' + userText.slice(0, 400))
      const NL = String.fromCharCode(10)
      const chunk = (delta: AnyMessage, finish: string | null): string =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-' + tag,
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fake-model',
          choices: [{ index: 0, delta, finish_reason: finish }]
        }) +
        NL + NL
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(chunk({ role: 'assistant', content: 'working ' + tag }, null))
      open.set(tag, response)
    })
  })
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  assert.ok(address && typeof address === 'object')

  const release = (tag: string): void => {
    const response = open.get(tag)
    assert.ok(response !== undefined, `the ${tag} response is open`)
    open.delete(tag)
    const NL = String.fromCharCode(10)
    const chunk = (delta: AnyMessage, finish: string | null): string =>
      'data: ' +
      JSON.stringify({
        id: 'chatcmpl-' + tag,
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fake-model',
        choices: [{ index: 0, delta, finish_reason: finish }]
      }) +
      NL + NL
    response.write(chunk({ content: ' done ' + tag }, null))
    response.write(chunk({}, 'stop'))
    response.write('data: [DONE]' + NL + NL)
    response.end()
  }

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
    const result = async (method: string, params?: unknown): Promise<State> => {
      const answer = await send(method, params)
      const outcome = answer.outcome as { ok?: boolean; result?: State; error?: string }
      assert.equal(outcome.ok, true, `${method} failed: ${String(outcome.error)}`)
      return outcome.result as State
    }
    const state = (): Promise<State> => result('state')
    const until = async (predicate: (s: State) => boolean, what: string): Promise<State> => {
      for (let waited = 0; waited < 8000; waited += 20) {
        const now = await state()
        if (predicate(now)) return now
        await wait(20)
      }
      assert.fail('timed out waiting for ' + what)
    }
    const untilOpen = async (tag: string): Promise<void> => {
      for (let waited = 0; waited < 8000; waited += 20) {
        if (open.has(tag)) return
        await wait(20)
      }
      assert.fail('timed out waiting for the model request ' + tag)
    }
    const texts = (s: State): string[] => (s.messages ?? []).map((message) => message.text ?? '')

    await result('configure', {
      provider: {
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        apiKey: 'test-key',
        model: 'fake-model',
        protocol: 'openai-chat',
        supportsImages: false
      },
      skillsDirectory: skills,
      chatsDirectory: chats
    })

    // ---- A runs; new chat B opens while A is still streaming; A keeps streaming in the background ----
    const promptA = await result('prompt', { text: 'A1 slow reply' })
    assert.equal((promptA as unknown as { accepted?: boolean }).accepted, true)
    await untilOpen('A1')
    const aRunning = await until((s) => s.status === 'running', 'A to start running')
    const chatA = aRunning.chatId as string
    assert.ok(chatA !== undefined)

    const newB = await result('chatNew')
    assert.notEqual(newB.chatId, chatA, 'chatNew opens a different conversation while A runs')
    assert.equal(newB.status, 'idle', 'the new chat is idle while A keeps running')
    assert.equal(newB.messages?.length, 0, 'the new chat does not inherit A messages')
    const chatB = newB.chatId as string

    await result('prompt', { text: 'B1 slow reply' })
    await untilOpen('B1')
    const bRunning = await until((s) => s.status === 'running', 'B to start running')
    assert.equal(bRunning.chatId, chatB)
    assert.ok(!texts(bRunning).some((text) => text.includes('A1')), 'B transcript has no A content')

    // Switching back to A shows A still running, with its own transcript; B remains running too.
    const backA = await result('chatOpen', { id: chatA })
    assert.equal(backA.chatId, chatA)
    assert.equal(backA.status, 'running', 'A is still running after a round trip through B')
    assert.ok(texts(backA).some((text) => text.includes('A1')))
    assert.ok(!texts(backA).some((text) => text.includes('B1')))

    release('A1')
    const aDone = await until((s) => s.status === 'idle' && texts(s).some((text) => text.includes('done A1')), 'A to finish')
    assert.equal(aDone.chatId, chatA)
    const backB = await result('chatOpen', { id: chatB })
    assert.equal(backB.chatId, chatB)
    assert.equal(backB.status, 'running', 'B kept running while A finished')
    assert.ok(!texts(backB).some((text) => text.includes('done A1')), 'A completion did not touch B')

    release('B1')
    await until((s) => s.status === 'idle' && texts(s).some((text) => text.includes('done B1')), 'B to finish')
    const reopenedA = await result('chatOpen', { id: chatA })
    assert.ok(texts(reopenedA).some((text) => text.includes('done A1')), 'A reply was persisted to its own chat record')

    // ---- a queued message in A continues in A while B is the open chat ----
    await result('prompt', { text: 'A2 slow reply' })
    await untilOpen('A2')
    const queued = await result('prompt', { text: 'A2 queued reply' })
    assert.equal((queued as unknown as { queued?: boolean }).queued, true)
    await result('chatNew')
    const bFresh = await state()
    assert.equal(bFresh.queue?.length ?? 0, 0, 'B has no queue from A')
    const aQueued = await result('chatOpen', { id: chatA })
    assert.equal(aQueued.queue?.length ?? 0, 1, 'A keeps its own queued message')
    await result('chatOpen', { id: chatB })
    release('A2')
    await untilOpen('A2')
    // The queued prompt starts in A after A's first reply while B is the foreground chat.
    assert.equal((await state()).chatId, chatB, 'A queued reply runs in the background while B stays open')
    release('A2')
    await result('chatOpen', { id: chatA })
    const doneA2 = await until((s) => s.chatId === chatA && s.status === 'idle' && texts(s).some((text) => text.includes('done A2')), 'A queued reply to finish')
    assert.ok(texts(doneA2).some((text) => text.includes('done A2')), 'A queued reply finished in A')

    // ---- Stop in A leaves B running; deleting a running background chat removes only that chat ----
    await result('prompt', { text: 'A3 stop me' })
    await untilOpen('A3')
    await result('chatOpen', { id: chatB })
    await result('prompt', { text: 'B3 stop isolation' })
    await untilOpen('B3')
    await result('chatOpen', { id: chatA })
    const stoppedA = await result('stop')
    assert.equal((stoppedA as unknown as { stopped?: boolean }).stopped, true)
    assert.equal((await state()).runStopReason, 'user', 'A records its own stop reason')
    await result('chatOpen', { id: chatB })
    assert.equal((await state()).status, 'running', 'stopping A did not stop B')
    release('B3')
    await until((s) => s.status === 'idle' && texts(s).some((text) => text.includes('done B3')), 'B to finish after A stop')

    await result('prompt', { text: 'A4 delete me' })
    await untilOpen('A4')
    const chatToDelete = (await state()).chatId as string
    await result('chatNew')
    await result('prompt', { text: 'B4 keep running' })
    await untilOpen('B4')
    const afterDelete = await result('chatDelete', { id: chatToDelete })
    assert.notEqual(afterDelete.chatId, chatToDelete, 'deleting a background chat keeps the open chat')
    assert.equal(afterDelete.status, 'running', 'deleting A did not disturb B')
    const list = (await send('chats')).outcome as { ok?: boolean; result?: Array<{ id?: string }> }
    assert.equal(list.ok, true)
    assert.ok(!(list.result ?? []).some((chat) => chat.id === chatToDelete), 'the deleted chat is gone from storage')
    release('B4')
    await until((s) => s.status === 'idle' && texts(s).some((text) => text.includes('done B4')), 'B to finish after deleting A')
  } finally {
    for (const response of open.values()) response.end()
    server.close()
  }
})
