/**
 * @kind regression
 *
 * The failure this file exists for: a long conversation's request was rejected by the provider, and
 * the user saw "the agent stopped working" attached to an ordinary new message. The budget is only
 * real if the request it produces still goes out and comes back, so this drives the actual direct
 * runner against a local server and inspects what it sent.
 *
 * It also pins the two things trimming must never do: drop the system prompt or drop the newest user
 * message. Those are asserted on the wire body, not on the trimmer's return value, because the wire is
 * what the provider rejects.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'

import { createDirectEngine } from '../src/agent/engines/direct.js'
import type { StoredWireMessage } from '../src/agent/chat-store.js'

const SYSTEM = 'You are Aster. Keep the permission card visible.'
const LATEST = 'last question, must survive every trim'

/** One round: the user asks, the model calls a tool, the tool returns a long page. */
const round = (index: number): StoredWireMessage[] => [
  { role: 'user', content: `question ${index}` },
  {
    role: 'assistant',
    content: `answer ${index} `.repeat(60),
    toolCalls: [{ id: `call-${index}`, name: 'fetch_page', arguments: '{"url":"https://example.com"}' }]
  },
  { role: 'tool', toolCallId: `call-${index}`, content: `page ${index} `.repeat(150) }
]

test('a long conversation is trimmed and the turn still completes', async () => {
  let sent: { messages?: Array<Record<string, unknown>> } = {}
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      sent = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof sent
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n')
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  assert.ok(address && typeof address === 'object')

  try {
    const engine = createDirectEngine({
      baseUrl: `http://127.0.0.1:${address.port}`,
      apiKey: 'test-key',
      model: 'test-model',
      protocol: 'openai-chat',
      // A text-only model on purpose: what this file measures is the request the budget produces,
      // and a provider that accepts pictures would add a second reason for the body to change shape.
      supportsImages: false
    })
    const history: StoredWireMessage[] = []
    for (let index = 0; index < 60; index += 1) history.push(...round(index))
    history.push({ role: 'user', content: LATEST })

    const before = history.reduce((sum, message) => sum + message.content.length, 0)
    assert.ok(before > 100_000, `the fixture must actually be long, was ${before} characters`)

    const result = await engine.completeTurn({
      history,
      systemPrompt: SYSTEM,
      tools: [],
      model: 'test-model',
      conversationId: 'long-conversation',
      effort: null,
      budgetTokens: 60_000,
      budgetChars: 40_000,
      signal: new AbortController().signal,
      onText: () => undefined
    })

    assert.equal(result.content, 'ok', 'the trimmed request still completes')

    const messages = sent.messages ?? []
    assert.ok(messages.length < history.length + 1, 'the body was trimmed, not sent whole')
    assert.equal(messages[0]?.role, 'system')
    assert.equal(messages[0]?.content, SYSTEM, 'the system prompt goes out whole')

    const sentChars = messages
      .slice(1)
      .reduce((sum, message) => {
        const content = typeof message.content === 'string' ? message.content : ''
        const calls = Array.isArray(message.tool_calls)
          ? (message.tool_calls as Array<{ function?: { arguments?: string } }>)
          : []
        return sum + content.length + calls.reduce((size, call) => size + (call.function?.arguments?.length ?? 0), 0)
      }, 0)
    assert.ok(sentChars <= 40_000, `the body must fit the character budget, was ${sentChars}`)

    const users = messages.filter((message) => message.role === 'user')
    assert.equal(users.at(-1)?.content, LATEST, 'the newest user message goes out whole')
    assert.ok(users.length < 61, 'older rounds were dropped rather than the request growing forever')

    // A tool call and its result are either both in or both out: a lone one makes the request invalid.
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]
      if (message.role !== 'assistant') continue
      const calls = Array.isArray(message.tool_calls) ? (message.tool_calls as Array<{ id: string }>) : []
      if (calls.length === 0) continue
      const next = messages[index + 1]
      assert.equal(next?.role, 'tool', 'an assistant with a tool call is followed by its result')
      assert.deepEqual(
        calls.map((call) => call.id),
        [String(next?.tool_call_id)],
        'the result belongs to that call'
      )
    }
  } finally {
    const closed = Promise.withResolvers<void>()
    server.close((error) => (error ? closed.reject(error) : closed.resolve()))
    await closed.promise
  }
})
