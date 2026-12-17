/**
 * Direct/CLI bridges: a fake runner proves the pi session can drive either engine through the same
 * streamSimple provider seam without touching the runners themselves.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { AgentEngine, EngineTurnRequest } from '../src/agent/engines/contract'
import { createAsterModelRuntime } from '../src/agent/pi/runtime'
import { bridgeContext, bridgeProviderId, registerBridgeModel } from '../src/agent/pi/bridges'
import { createAsterPiSession } from '../src/agent/pi/session'
import { loadPiSdk } from '../src/agent/pi/sdk'

const fakeEngine = (requests: EngineTurnRequest[]): AgentEngine => ({
  id: 'fake',
  listModels: async () => [],
  completeTurn: async (request) => {
    requests.push(request)
    request.onText('bridged ')
    return { content: 'bridged answer', toolCalls: [], startedAt: Date.now() }
  }
})

test('direct and CLI bridges convert a pi session request and return its streamed answer', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-pi-bridge-'))
  const sdk = await loadPiSdk()
  const runtime = await createAsterModelRuntime({ modelsPath: null })
  const requests: EngineTurnRequest[] = []
  try {
    for (const engineId of ['direct', 'claude-code']) {
      const model = await registerBridgeModel(runtime, {
        engine: fakeEngine(requests),
        engineId,
        modelId: 'bridge-model',
        conversationId: 'chat-1',
        budgetTokens: 60_000,
        budgetChars: 40_000
      })
      assert.equal(model.provider, bridgeProviderId(engineId))
      const handle = await createAsterPiSession({
        cwd: root,
        agentDir: root,
        runtime,
        model,
        sessionManager: sdk.SessionManager.inMemory(root),
        systemPrompt: 'bridge system prompt',
        tools: [],
        contextBudget: { tokens: 60_000, chars: 40_000 }
      })
      try {
        await handle.session.prompt('hello ' + engineId)
        assert.equal(handle.session.messages.at(-1)?.role, 'assistant')
        const request = requests.at(-1)
        assert.ok(request)
        assert.equal(request?.systemPrompt, 'bridge system prompt')
        assert.equal(request?.model, 'bridge-model')
        assert.equal(request?.conversationId, 'chat-1')
        assert.equal(request?.history.at(-1)?.role, 'user')
        assert.match(String(request?.history.at(-1)?.content), new RegExp('hello ' + engineId))
      } finally {
        handle.dispose()
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('bridgeContext converts system, tools, images, multiple tool calls and tool results', () => {
  const context = {
    systemPrompt: 'ignored',
    messages: [
      {
        role: 'system',
        content: 'system one',
        toolsAdded: [{ name: 'act', description: 'do', parameters: { type: 'object' } }]
      },
      {
        role: 'system',
        content: 'system two',
        toolsRemoved: [{ name: 'act' }]
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', data: 'AAAA', mimeType: 'image/png' }
        ]
      },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'calling' },
          { type: 'toolCall', id: 'c1', name: 'read_tab', arguments: { tabId: 1 } },
          { type: 'toolCall', id: 'c2', name: 'list_tabs', arguments: {} }
        ]
      },
      {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'read_tab',
        content: [
          { type: 'text', text: 'page' },
          { type: 'image', data: 'BBBB', mimeType: 'image/png' }
        ],
        isError: false
      }
    ]
  }
  const converted = bridgeContext(context as never)
  assert.equal(converted.systemPrompt, 'system one\n\nsystem two')
  assert.deepEqual(converted.tools, [], 'removed tool declarations stay removed')
  assert.deepEqual(converted.history[0], { role: 'user', content: 'look', images: [{ mediaType: 'image/png', data: 'AAAA' }] })
  assert.deepEqual(converted.history[1], {
    role: 'assistant',
    content: 'calling',
    toolCalls: [
      { id: 'c1', name: 'read_tab', arguments: '{"tabId":1}' },
      { id: 'c2', name: 'list_tabs', arguments: '{}' }
    ]
  })
  assert.match(String(converted.history[2]?.content), /page/)
  assert.match(String(converted.history[2]?.content), /1 tool-result image\(s\) omitted/)
})
