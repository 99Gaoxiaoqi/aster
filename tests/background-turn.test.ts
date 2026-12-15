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
import { TimeoutError } from '../src/agent/with-timeout'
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

const setup = (
  reply: string,
  options: { provider?: ProviderConfig | null; engine?: boolean; effort?: string } = {}
) => {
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
    selection: {
      engineId: 'pi',
      model: 'background-model',
      ...(options.effort === undefined ? {} : { effort: options.effort })
    },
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

test('the skill writer keeps the conversation\'s own id, effort and JSON answer', async () => {
  const { turns, requests } = setup('```json\n{"question":{"text":"which one?","suggested":"this one"}}\n```', {
    effort: 'high'
  })

  const answer = await turns.skillWriter({
    conversation: 'USER: make me a skill',
    existing: '- older-skill: does something close',
    conversationId: 'skill-chat-1',
    signal: new AbortController().signal,
    answer: undefined
  })

  assert.deepEqual(answer, { question: { text: 'which one?', suggested: 'this one' } }, 'the fenced JSON is parsed, not returned as text')
  assert.equal(requests[0].conversationId, 'skill-chat-1', 'the id belongs to the caller so a stop can put it down')
  assert.equal(requests[0].effort, 'high', 'the stored preference on the conversation decides the level')
  assert.match(requests[0].history[0].content, /Existing skills:\n- older-skill: does something close/)
  assert.doesNotMatch(requests[0].history[0].content, /The user answered the earlier question/, 'no answer yet means no line about one')
})

test('the skill writer reports an unparseable answer as no answer, and forwards the caller\'s stop', async () => {
  const { turns, requests } = setup('I could not decide.')
  const stopped = new AbortController()
  stopped.abort()

  const answer = await turns.skillWriter({
    conversation: 'USER: make me a skill',
    existing: '',
    conversationId: 'skill-chat-2',
    signal: stopped.signal,
    answer: undefined
  })

  assert.equal(answer, null, 'a reply with no JSON object is an outcome the caller reports, not a throw')
  assert.equal(requests[0].signal.aborted, true, 'a stop that landed before the turn still reaches the request')
})

test('the offer writer gives up at the deadline and frees the request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: EngineTurnRequest[] = []
  const never: AgentEngine = {
    id: 'pi',
    completeTurn: (request) => {
      requests.push(request)
      return new Promise(() => undefined)
    },
    listModels: async () => []
  }
  const turns = createBackgroundTurns(
    {
      selection: { engineId: 'pi', model: 'background-model' },
      engineCatalog: catalog,
      engines: new Map([['pi', never]])
    },
    () => ({ provider, models })
  )

  const pending = turns.offerWriter('turn this into one skill')
  t.mock.timers.tick(60_000)
  await assert.rejects(
    pending,
    (error: unknown) => error instanceof TimeoutError && error.milliseconds === 60_000
  )
  assert.match(requests[0].conversationId, /^offer-/, 'the offer writer keeps its own fresh conversation')
  assert.equal(requests[0].signal.aborted, true, 'the deadline aborts the provider request instead of leaving it paying')
  assert.equal(requests[0].budgetChars, undefined, 'the offer writer never sent a character budget, and this move keeps that')
})
