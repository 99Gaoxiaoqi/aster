/**
 * @kind regression
 *
 * The three background turn callers share a skeleton but not an answer contract. These cases pin the
 * differences before the skeleton is merged: Activity and the selection card reject an empty answer,
 * tab organisation returns it; only the selection card trims the text it returns.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createBackgroundTurns, type BackgroundTurnSession } from '../src/agent/background-turn'
import type { AgentEngine, EngineTurnRequest } from '../src/agent/engines/contract'
import type { EngineInfo } from '../src/shared/engines'
import type { AgentModelsSettings, ProviderConfig } from '../src/shared/types'

const provider: ProviderConfig = {
  baseUrl: 'https://example.test/v1',
  apiKey: 'test-key',
  model: 'conversation-model',
  protocol: 'openai-chat',
  supportsImages: false
}

const models: AgentModelsSettings = {
  subagent: { engineId: '', model: '' },
  background: { engineId: '', model: '' },
  translate: { engineId: '', model: '' }
}

const catalog: EngineInfo[] = [
  {
    id: 'pi',
    name: 'pi',
    state: 'ready',
    supportsImages: false,
    models: [{ id: 'background-model', name: 'background-model', effortLevels: ['minimal', 'low', 'high'] }]
  }
]

const setup = (reply: string, options: { provider?: ProviderConfig | null; engine?: boolean } = {}) => {
  const requests: EngineTurnRequest[] = []
  const engine: AgentEngine = {
    id: 'pi',
    completeTurn: async (request) => {
      requests.push(request)
      return { content: reply, toolCalls: [], startedAt: 1 }
    },
    listModels: async () => []
  }
  const session: BackgroundTurnSession = {
    selection: { engineId: 'pi', model: 'background-model' },
    engineCatalog: catalog,
    engines: new Map(options.engine === false ? [] : [['pi', engine]])
  }
  const turns = createBackgroundTurns(session, () => ({
    provider: options.provider === undefined ? provider : options.provider,
    models
  }))
  return { turns, requests }
}

test('background answers keep their whitespace except the selection card, which trims', async () => {
  const { turns, requests } = setup('  keep the spaces  ')

  const activity = await turns.activityInterpret({ system: 'system', prompt: 'prompt', maxTokens: 10 })
  const organize = await turns.organizeTabs({ system: 'system', prompt: 'prompt' })
  const selection = await turns.selectionTurn({ kind: 'explain', text: 'selection', language: 'en' })

  assert.equal(activity.text, '  keep the spaces  ')
  assert.equal(organize.text, '  keep the spaces  ')
  assert.equal(selection.text, 'keep the spaces')
  assert.equal(requests[2].effort, 'low', 'the selection card runs at low effort')
  assert.match(requests[2].conversationId, /^selection-/, 'the selection card keeps its own fresh conversation')
})

test('an empty answer is refused by Activity and selection, but returned by tab organisation', async () => {
  const empty = '  \n  '
  const { turns, requests } = setup(empty)

  await assert.rejects(
    turns.activityInterpret({ system: 'system', prompt: 'prompt', maxTokens: 10 }),
    /^Error: The model returned no answer\.$/
  )
  await assert.rejects(
    turns.selectionTurn({ kind: 'ask', text: 'question', language: 'en' }),
    /^Error: The model returned no answer\.$/
  )
  assert.deepEqual(await turns.organizeTabs({ system: 'system', prompt: 'prompt' }), {
    text: empty,
    model: 'background-model'
  })
  assert.equal(requests[2].effort, 'minimal', 'tab organisation keeps Activity\'s effort')
  assert.match(requests[2].conversationId, /^organize-/, 'tab organisation keeps its own fresh conversation')
})

test('configuration and missing-engine failures keep their exact messages', async () => {
  const unconfigured = setup('answer', { provider: null }).turns
  const missingEngine = setup('answer', { engine: false }).turns

  for (const call of [
    () => unconfigured.activityInterpret({ system: 'system', prompt: 'prompt', maxTokens: 10 }),
    () => unconfigured.organizeTabs({ system: 'system', prompt: 'prompt' }),
    () => unconfigured.selectionTurn({ kind: 'rewrite', text: 'text', language: 'en' })
  ]) {
    await assert.rejects(call, /^Error: Configure a model provider first\.$/)
  }

  for (const call of [
    () => missingEngine.activityInterpret({ system: 'system', prompt: 'prompt', maxTokens: 10 }),
    () => missingEngine.organizeTabs({ system: 'system', prompt: 'prompt' }),
    () => missingEngine.selectionTurn({ kind: 'rewrite', text: 'text', language: 'en' })
  ]) {
    await assert.rejects(call, /^Error: The selected engine is not available\.$/)
  }

  const valid = setup('answer')
  await valid.turns.activityInterpret({ system: 'system', prompt: 'prompt', maxTokens: 10 })
  assert.equal(valid.requests[0].effort, 'minimal', 'Activity keeps the lowest-effort route')
  assert.match(valid.requests[0].conversationId, /^activity-/, 'Activity keeps its own fresh conversation')
})
