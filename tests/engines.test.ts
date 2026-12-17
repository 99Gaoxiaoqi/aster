/**
 * @kind regression
 *
 * The rules behind switching engines mid-conversation, and the effort negotiation those engines rely
 * on. Each assertion is about behavior that used to be impossible to get wrong because there was one
 * engine: a second runner makes "which one ran?" a question the conversation has to answer correctly.
 *
 * Tested here rather than through the agent process: the agent is an entry point that requires an
 * Electron parent port, and the decision rules are deliberately plain functions so they can be driven
 * without one. The process still constructs these same functions (see `src/agent/index.ts`).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CLAUDE_ENGINE,
  CODEX_ENGINE,
  DIRECT_ENGINE,
  PI_ENGINE,
  canSwitchEngine,
  closestKnownModel,
  engineCatalog,
  imageInputProblem,
  inheritCapabilities,
  modelInfoOf,
  planEngineSwitch,
  resolveJobSelection,
  resolveSelection,
  resolveStoredSelection,
  usableEngines,
  withConfiguredModel
} from '../src/shared/engines'
import { EFFORT_LEVELS, negotiateEffort } from '../src/shared/effort'
import {
  enqueueMessage,
  summarizeQueue,
  takeMessage,
  takeNextMessage
} from '../src/agent/message-queue'
import { DEFAULT_AGENT_MODELS, sanitizeAgentModels } from '../src/main/agent-models'

const catalog = (piAvailable = true, hasKey = true, supportsImages = true) =>
  engineCatalog({ model: 'gpt-4.1-mini', hasKey, supportsImages, piAvailable })

test('the catalog offers exactly the two runners, pi first, with the configured model', () => {
  const engines = catalog()
  assert.deepEqual(engines.map((engine) => engine.id), [PI_ENGINE, DIRECT_ENGINE])
  assert.equal(new Set(engines.map((engine) => engine.id)).size, engines.length, 'two entries must not share an id')
  for (const engine of engines) {
    assert.deepEqual(engine.models.map((model) => model.id), ['gpt-4.1-mini'])
  }
})

test('effort is declared per model: pi offers levels, direct offers none', () => {
  const engines = catalog()
  const pi = engines.find((engine) => engine.id === PI_ENGINE)
  const direct = engines.find((engine) => engine.id === DIRECT_ENGINE)
  assert.deepEqual(pi?.models[0]?.effortLevels, EFFORT_LEVELS)
  assert.deepEqual(direct?.models[0]?.effortLevels, [], 'a runner that sends no effort must not advertise any')
})

test('a missing key or model makes both runners need configuration, with a reason', () => {
  for (const engine of catalog(true, false)) {
    assert.equal(engine.state, 'needs-config')
    // The explanation can be the engine's own words (`reason`) or, for the runners that ship here, a
    // code the renderer words in the reader's language (#59). What may not happen is neither: a state
    // without an explanation is a dead menu row.
    const explained = (engine.reason ?? '').length > 0 || engine.reasonCode !== undefined
    assert.ok(explained, 'a state without a reason is a dead menu row')
  }
  assert.deepEqual(usableEngines(catalog(true, false)), [])
})

test('a pi runtime that did not load is unavailable, and direct keeps working', () => {
  const engines = engineCatalog({
    model: 'gpt-4.1-mini',
    hasKey: true,
    supportsImages: true,
    piAvailable: false,
    piProblem: 'Cannot find module'
  })
  assert.equal(engines.find((engine) => engine.id === PI_ENGINE)?.state, 'unavailable')
  assert.equal(engines.find((engine) => engine.id === DIRECT_ENGINE)?.state, 'ready')
  assert.deepEqual(usableEngines(engines).map((engine) => engine.id), [DIRECT_ENGINE])
  assert.match(engines[0]?.reason ?? '', /Cannot find module/)
})

test('a stored selection names the runner it ran on, including its effort preference', () => {
  const engines = catalog()
  const chosen = resolveSelection(engines, {
    engineId: DIRECT_ENGINE,
    model: 'gpt-4.1-mini',
    effort: 'high'
  })
  assert.deepEqual(chosen, { engineId: DIRECT_ENGINE, model: 'gpt-4.1-mini', effort: 'high' })
  assert.equal(modelInfoOf(engines, chosen!)?.effortLevels.length, 0)
})

test('a selection whose engine disappeared falls back to one that can run, and says so', () => {
  const engines = catalog(false)
  const chosen = resolveSelection(engines, { engineId: PI_ENGINE, model: 'gone-model' })
  assert.equal(chosen?.engineId, DIRECT_ENGINE, 'the answer is what ran, not what was stored')
  assert.equal(chosen?.model, 'gpt-4.1-mini')
  assert.equal(resolveSelection(catalog(true, false), { engineId: PI_ENGINE, model: 'gpt-4.1-mini' }), null)
})

test('the switch is refused while a reply is running, and also while it is starting', () => {
  assert.equal(canSwitchEngine('running'), false)
  assert.equal(canSwitchEngine('starting'), false)
  assert.equal(canSwitchEngine('idle'), true)
  assert.equal(canSwitchEngine('error'), true)

  const engines = catalog()
  const planned = planEngineSwitch(engines, PI_ENGINE, { engineId: DIRECT_ENGINE, model: 'gpt-4.1-mini' }, 'running')
  assert.deepEqual(planned, { ok: false, reason: 'running' })
})

test('switching runners is marked as a change; changing model or effort on one runner is not', () => {
  const engines = catalog()
  const across = planEngineSwitch(engines, PI_ENGINE, { engineId: DIRECT_ENGINE, model: 'gpt-4.1-mini' }, 'idle')
  assert.deepEqual(across, { ok: true, changed: true }, 'a different runner gets the divider')
  const within = planEngineSwitch(engines, PI_ENGINE, { engineId: PI_ENGINE, model: 'gpt-4.1-mini' }, 'idle')
  assert.deepEqual(within, { ok: true, changed: false }, 'one runner, one transcript, no divider')
})

test('switching to an unavailable runner or an unknown model is refused before anything is written', () => {
  const engines = catalog(false)
  assert.deepEqual(
    planEngineSwitch(engines, DIRECT_ENGINE, { engineId: PI_ENGINE, model: 'gpt-4.1-mini' }, 'idle'),
    { ok: false, reason: 'not-ready' }
  )
  assert.deepEqual(
    planEngineSwitch(engines, DIRECT_ENGINE, { engineId: 'nope', model: 'gpt-4.1-mini' }, 'idle'),
    { ok: false, reason: 'unknown-engine' }
  )
  assert.deepEqual(
    planEngineSwitch(engines, DIRECT_ENGINE, { engineId: DIRECT_ENGINE, model: 'nope' }, 'idle'),
    { ok: false, reason: 'unknown-model' }
  )
})

// ---------------------------------------------------------------- effort negotiation

test('a supported effort is sent unchanged', () => {
  assert.deepEqual(negotiateEffort('high', ['low', 'medium', 'high', 'max']), {
    effort: 'high',
    adjusted: false,
    ignored: false
  })
})

test('an unsupported effort steps down to the nearest supported level at or below it', () => {
  assert.deepEqual(negotiateEffort('max', ['low', 'medium']), {
    effort: 'medium',
    adjusted: true,
    ignored: false
  })
  assert.deepEqual(negotiateEffort('high', ['minimal', 'low']), {
    effort: 'low',
    adjusted: true,
    ignored: false
  })
  assert.deepEqual(negotiateEffort('minimal', ['low', 'medium']), {
    effort: 'low',
    adjusted: true,
    ignored: false
  })
})

test('no effort parameter is sent when nobody asked for one, or the model offers none', () => {
  assert.deepEqual(negotiateEffort(null, ['high']), { effort: null, adjusted: false, ignored: false })
  assert.deepEqual(negotiateEffort(undefined, []), { effort: null, adjusted: false, ignored: false })
  assert.deepEqual(negotiateEffort('high', []), { effort: null, adjusted: false, ignored: true })
})

test('an unrecognised level is not forwarded to a provider as-is', () => {
  assert.deepEqual(negotiateEffort('turbo', ['low', 'high']), {
    effort: null,
    adjusted: false,
    ignored: true
  })
})

// ---------------------------------------------------------------- queue

const request = (text: string) => ({ text })

test('queued messages keep arrival order and leave it oldest-first', () => {
  const first = enqueueMessage([], request('one'), 1, 'a').items
  const both = enqueueMessage(first, request('two'), 2, 'b').items
  assert.deepEqual(both.map((item) => item.id), ['a', 'b'])
  const taken = takeNextMessage(both)
  assert.equal(taken?.item.id, 'a')
  assert.deepEqual(taken?.items.map((item) => item.id), ['b'])
  assert.equal(takeNextMessage([]), null)
})

test('send-now takes one message out of the middle and leaves the rest in order', () => {
  let items = enqueueMessage([], request('one'), 1, 'a').items
  items = enqueueMessage(items, request('two'), 2, 'b').items
  items = enqueueMessage(items, request('three'), 3, 'c').items
  const taken = takeMessage(items, 'b')
  assert.equal(taken?.item.request.text, 'two')
  assert.deepEqual(taken?.items.map((item) => item.id), ['a', 'c'])
  assert.equal(takeMessage(items, 'missing'), null)
})

test('the panel sees text and counts, never image bytes', () => {
  const withAttachments = enqueueMessage(
    [],
    {
      text: 'look',
      images: [{ mediaType: 'image/png', data: 'AAAA' }],
      references: [{ title: 'Example', url: 'https://example.com' }],
      skill: 'summarise'
    },
    5,
    'q'
  ).items
  const [summary] = summarizeQueue(withAttachments)
  assert.deepEqual(summary, { id: 'q', text: 'look', createdAt: 5, images: 1, references: 1, skill: 'summarise', mode: 'followUp' })
  assert.equal('request' in (summary as object), false, 'the queue view must not carry the request body')
})

// ---------------------------------------------------------------- model assignments

test('a fresh install follows the conversation for every job', () => {
  assert.deepEqual(DEFAULT_AGENT_MODELS, {
    subagent: { engineId: '', model: '' },
    background: { engineId: '', model: '' },
    translate: { engineId: '', model: '' }
  })
})

test('a half-written assignment falls back to follow instead of running an engine default', () => {
  assert.deepEqual(sanitizeAgentModels({ translate: { engineId: 'pi', model: '' } }).translate, {
    engineId: '',
    model: ''
  })
  assert.deepEqual(
    sanitizeAgentModels({ translate: { engineId: 'pi', model: 'm' } }).translate,
    { engineId: 'pi', model: 'm' }
  )
  assert.deepEqual(sanitizeAgentModels(null), DEFAULT_AGENT_MODELS)
})

// ---------------------------------------------------------------- discovered models

test('a model the build does not know inherits its closest relative, and a different family inherits nothing', () => {
  const known = [
    { id: 'gpt-6.1-sol', name: 'sol', effortLevels: ['low', 'high'], defaultEffort: 'high' },
    { id: 'text-embedding-3-small', name: 'embed', effortLevels: [] }
  ]
  assert.equal(closestKnownModel(known, 'gpt-6.1-terra')?.id, 'gpt-6.1-sol')
  assert.equal(closestKnownModel(known, 'text-embedding-4-large')?.id, 'text-embedding-3-small')
  assert.equal(closestKnownModel(known, 'llama-9'), undefined, 'another family is not a relative')

  const inherited = inheritCapabilities(known, [
    { id: 'gpt-6.1-terra' },
    { id: 'gpt-6.1-terra-2025-08-01' },
    { id: 'llama-9' }
  ])
  assert.deepEqual(inherited[0]?.effortLevels, ['low', 'high'], 'the family keeps its effort menu')
  assert.equal(inherited[0]?.defaultEffort, 'high')
  assert.deepEqual(inherited[1]?.effortLevels, ['low', 'high'], 'a dated snapshot is the same family')
  assert.deepEqual(inherited[2]?.effortLevels, [], 'nothing to inherit means nothing offered')
})

test('what the provider says about a model wins over what its relative says', () => {
  const inherited = inheritCapabilities(
    [{ id: 'gpt-6.1-sol', name: 'sol', effortLevels: ['low', 'high'] }],
    [{ id: 'gpt-6.1-terra', effortLevels: [] }]
  )
  assert.deepEqual(inherited[0]?.effortLevels, [], 'a declared empty list is a declaration, not an absence')
})

test('discovered models appear after the configured model, per runner', () => {
  const engines = engineCatalog({
    model: 'gpt-4.1-mini',
    hasKey: true,
    supportsImages: true,
    piAvailable: true,
    discovered: {
      pi: [{ id: 'gpt-4.1', name: 'GPT-4.1', effortLevels: EFFORT_LEVELS }],
      direct: [{ id: 'gpt-4.1', name: 'GPT-4.1', effortLevels: [] }]
    }
  })
  assert.deepEqual(
    engines.find((engine) => engine.id === PI_ENGINE)?.models.map((model) => model.id),
    ['gpt-4.1-mini', 'gpt-4.1']
  )
  assert.deepEqual(engines.find((engine) => engine.id === DIRECT_ENGINE)?.models[1]?.effortLevels, [])
})

test('an available CLI joins the catalog; an unavailable one is not a row', () => {
  const engines = engineCatalog({
    model: 'gpt-4.1-mini',
    hasKey: true,
    supportsImages: true,
    piAvailable: true,
    cli: [
      {
        id: CLAUDE_ENGINE,
        name: 'Claude Code',
        available: true,
        version: '2.1.325',
        models: [{ id: 'sonnet', name: 'Sonnet', effortLevels: [] }]
      },
      {
        id: CODEX_ENGINE,
        name: 'Codex',
        available: false,
        reason: 'not installed',
        models: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex', effortLevels: [] }]
      }
    ]
  })
  assert.deepEqual(engines.map((engine) => engine.id), [PI_ENGINE, DIRECT_ENGINE, CLAUDE_ENGINE])
  const claude = engines[2]
  assert.equal(claude?.state, 'ready')
  assert.equal(claude?.version, '2.1.325')
})

test('a job choice that still runs is used; a stale or empty one follows the conversation', () => {
  const engines = catalog()
  const conversation = { engineId: PI_ENGINE, model: 'gpt-4.1-mini' }
  assert.deepEqual(resolveJobSelection(engines, conversation, { engineId: '', model: '' }), conversation)
  assert.deepEqual(
    resolveJobSelection(engines, conversation, { engineId: DIRECT_ENGINE, model: 'gpt-4.1-mini' }),
    { engineId: DIRECT_ENGINE, model: 'gpt-4.1-mini' }
  )
  assert.deepEqual(
    resolveJobSelection(engines, conversation, { engineId: 'gone', model: 'x' }),
    conversation,
    'a model that disappeared must not break saving a skill'
  )
  assert.deepEqual(
    resolveJobSelection(engines, conversation, { engineId: DIRECT_ENGINE, model: 'gone' }),
    conversation
  )
  assert.equal(resolveJobSelection(engines, null, { engineId: '', model: '' }), null)
})

// ---------------------------------------------------------------- configured model capabilities

test('the provider declaration for the configured model is merged, not skipped', () => {
  const merged = withConfiguredModel(
    'gpt-6.1-sol',
    [
      { id: 'gpt-6.1-sol', name: 'Sol from provider', effortLevels: ['low', 'high'], defaultEffort: 'high' },
      { id: 'gpt-6.1-terra', name: 'Terra', effortLevels: ['low'] }
    ],
    []
  )
  assert.deepEqual(merged, [
    { id: 'gpt-6.1-sol', name: 'Sol from provider', effortLevels: ['low', 'high'], defaultEffort: 'high', isDefault: true },
    { id: 'gpt-6.1-terra', name: 'Terra', effortLevels: ['low'] }
  ])
})

test('a configured model the provider did not list keeps its fallback capabilities and comes first', () => {
  const merged = withConfiguredModel(
    'configured',
    [{ id: 'other', name: 'Other', effortLevels: [] }],
    ['low', 'high']
  )
  assert.deepEqual(merged.map((model) => model.id), ['configured', 'other'])
  assert.deepEqual(merged[0]?.effortLevels, ['low', 'high'])
})

// ---------------------------------------------------------------- stored selection during discovery

test('a stored CLI pair is not matched while the CLI is still undetected, and is matched once it appears', () => {
  const before = resolveStoredSelection(catalog(), { engineId: CLAUDE_ENGINE, model: 'sonnet' })
  assert.equal(before.selection?.engineId, PI_ENGINE, 'the fallback is what can actually run')
  assert.equal(before.matched, false, 'the fallback must not be persisted over the stored pair')

  const withCli = engineCatalog({
    model: 'gpt-4.1-mini',
    hasKey: true,
    supportsImages: true,
    piAvailable: true,
    cli: [
      {
        id: CLAUDE_ENGINE,
        name: 'Claude Code',
        available: true,
        models: [{ id: 'sonnet', name: 'Sonnet', effortLevels: [] }]
      }
    ]
  })
  const after = resolveStoredSelection(withCli, { engineId: CLAUDE_ENGINE, model: 'sonnet' })
  assert.deepEqual(after.selection, { engineId: CLAUDE_ENGINE, model: 'sonnet' })
  assert.equal(after.matched, true)
})

test('a conversation that never chose has no preference to protect', () => {
  const resolved = resolveStoredSelection(catalog(), { engineId: '', model: 'gpt-4.1-mini' })
  assert.equal(resolved.matched, true, 'the first usable pair is the real answer, not a stand-in')
  assert.equal(resolved.selection?.engineId, PI_ENGINE)
})

// ---------------------------------------------------------------- image input capability

test('only the in-app runners declare image input; a CLI attachment is refused with a sentence', () => {
  const engines = engineCatalog({
    model: 'gpt-4.1-mini',
    hasKey: true,
    supportsImages: true,
    piAvailable: true,
    cli: [
      {
        id: CLAUDE_ENGINE,
        name: 'Claude Code',
        available: true,
        models: [{ id: 'sonnet', name: 'Sonnet', effortLevels: [] }]
      }
    ]
  })
  assert.equal(engines.find((engine) => engine.id === PI_ENGINE)?.supportsImages, true)
  assert.equal(engines.find((engine) => engine.id === DIRECT_ENGINE)?.supportsImages, true)
  assert.equal(engines.find((engine) => engine.id === CLAUDE_ENGINE)?.supportsImages, false)

  const problem = imageInputProblem(engines, { engineId: CLAUDE_ENGINE }, 2)
  assert.match(problem ?? '', /Claude Code cannot receive image attachments/)
  assert.match(problem ?? '', /switch this conversation to Direct or pi/)
  assert.equal(imageInputProblem(engines, { engineId: CLAUDE_ENGINE }, 0), null)
  assert.equal(imageInputProblem(engines, { engineId: DIRECT_ENGINE }, 1), null)
})

test('a text-only model makes the in-app runners refuse images, and says which switch to turn on', () => {
  const engines = catalog(true, true, false)
  assert.equal(engines.find((engine) => engine.id === PI_ENGINE)?.supportsImages, false)
  assert.equal(engines.find((engine) => engine.id === DIRECT_ENGINE)?.supportsImages, false)

  const problem = imageInputProblem(engines, { engineId: DIRECT_ENGINE }, 1)
  assert.match(problem ?? '', /configured model does not accept image input/)
  assert.match(problem ?? '', /Model supports images/)
  assert.equal(
    imageInputProblem(engines, { engineId: DIRECT_ENGINE }, 0),
    null,
    'no attachment means nothing to refuse'
  )
})
