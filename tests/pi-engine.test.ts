import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createPiEngine } from '../src/agent/engines/pi'
import type { ProviderConfig } from '../src/shared/types'

const chunk = (delta: Record<string, unknown>, finish: string | null): string =>
  'data: ' + JSON.stringify({
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'fake-model',
    choices: [{ index: 0, delta, finish_reason: finish }]
  }) + '\n\n'

test('the pi engine streams through ModelRuntime and returns tool calls', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-pi-engine-'))
  let requests = 0
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      requests += 1
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      if (requests === 1) {
        response.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'list_tabs', arguments: '{}' } }] }, null))
        response.write(chunk({}, 'tool_calls'))
      } else {
        response.write(chunk({ role: 'assistant', content: 'done' }, null))
        response.write(chunk({}, 'stop'))
      }
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const provider: ProviderConfig = {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: 'test-key',
    model: 'fake-model',
    protocol: 'openai-chat',
    supportsImages: false
  }
  const engine = createPiEngine(provider, { authPath: path.join(root, 'auth.json'), modelsPath: null })
  try {
    const first = await engine.completeTurn({
      history: [{ role: 'user', content: 'hi' }],
      systemPrompt: 'be helpful',
      tools: [],
      model: 'fake-model',
      conversationId: 'chat-1',
      effort: null,
      budgetTokens: 60_000,
      signal: new AbortController().signal,
      onText: () => undefined
    })
    assert.equal(first.toolCalls[0]?.name, 'list_tabs')
    assert.equal(first.toolCalls[0]?.id, 'call-1')
    const second = await engine.completeTurn({
      history: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'call-1', name: 'list_tabs', arguments: '{}' }] },
        { role: 'tool', toolCallId: 'call-1', content: '[]' }
      ],
      systemPrompt: 'be helpful',
      tools: [],
      model: 'fake-model',
      conversationId: 'chat-1',
      effort: null,
      budgetTokens: 60_000,
      signal: new AbortController().signal,
      onText: () => undefined
    })
    assert.equal(second.content, 'done')
  } finally {
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
})
