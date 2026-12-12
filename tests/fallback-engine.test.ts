/**
 * @kind detection
 *
 * Why the reply is not on the pair the conversation stored - said with both names, or not said at all.
 *
 * The card's finding was a silence: a Codex conversation quietly ran on Claude Code, the panel said
 * "CLI 未就绪，本次用 Claude Code · 默认", and the only runner named in that sentence was the stand-in.
 * The owner read the silence as "the product's default engine is Claude Code" and asked why it was not
 * pi. So the negative proof here is not "the line exists" but **the line names the runner you had** -
 * an assertion a sentence about the fallback alone cannot pass.
 *
 * The three causes are kept apart for the same reason the failure sentences are: "not on this machine",
 * "cannot run" and "that model is gone" send the reader to three different places, and a single generic
 * sentence ("已切换") is true of all three and useful for none.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { fallbackFromOf, fallbackReason, type EngineInfo } from '../src/shared/engines.js'
import { provisionalFrom } from '../src/agent/fallback-note.js'
import { fallbackSentence, type FallbackNames } from '../src/renderer/src/copy/fallback-engine.js'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(root, relative), 'utf8')

const model = (id: string, isDefault = false) => ({
  id,
  name: id,
  effortLevels: [],
  ...(isDefault ? { isDefault } : {})
})

const catalog: EngineInfo[] = [
  { id: 'pi', name: 'pi', state: 'ready', supportsImages: true, models: [model('gpt-4.1-mini', true)] },
  { id: 'claude-code', name: 'Claude Code', state: 'ready', supportsImages: false, models: [model('default', true), model('sonnet')] },
  { id: 'codex', name: 'Codex', state: 'unavailable', reason: 'codex --version exited with 1', supportsImages: false, models: [] }
]

const names: FallbackNames = {
  previous: 'Codex',
  previousModel: 'gpt-5',
  running: 'Claude Code · 默认',
  where: '设置 › Agent › Agent 引擎'
}

test('the three ways a stored pair can fail to run are told apart', () => {
  // Not shipped / not detected at all: the catalog has never heard of it.
  assert.equal(fallbackReason(catalog, { engineId: 'gemini-cli', model: 'pro' }), 'engine-missing')
  // In the catalog, cannot run: the panel must not tell the reader to install what is already there.
  assert.equal(fallbackReason(catalog, { engineId: 'codex', model: 'gpt-5' }), 'engine-unavailable')
  // Runs fine, no longer offers that model: neither of the two answers above would be true.
  assert.equal(fallbackReason(catalog, { engineId: 'claude-code', model: 'haiku-3' }), 'model-gone')
})

test('nothing fell back means nothing is said - not a guess at a cause', () => {
  // A conversation that never chose is not a stand-in, and neither is one whose pair still resolves.
  assert.equal(fallbackReason(catalog, { engineId: '', model: '' }), null)
  assert.equal(fallbackReason(catalog, { engineId: 'pi', model: 'gpt-4.1-mini' }), null)
  assert.equal(fallbackFromOf(catalog, { engineId: 'pi', model: 'gpt-4.1-mini' }), null)
})

test('the record carries the runner it had, by catalog name when the catalog still has it', () => {
  const missing = fallbackFromOf(catalog, { engineId: 'gemini-cli', model: 'pro' })
  assert.deepEqual(missing, { engineId: 'gemini-cli', model: 'pro', why: 'engine-missing' })

  const broken = fallbackFromOf(catalog, { engineId: 'codex', model: 'gpt-5' })
  assert.equal(broken?.engineName, 'Codex', 'a runner the catalog knows is named the way the catalog names it')
  assert.equal(broken?.why, 'engine-unavailable')
})

test('every sentence names the runner you had, the one running now, and the screen to open', () => {
  for (const language of ['zh-CN', 'en'] as const) {
    for (const why of ['engine-missing', 'engine-unavailable', 'model-gone'] as const) {
      const from = { engineId: 'codex', model: 'gpt-5', why }
      const sentence = fallbackSentence(from, names, language)
      assert.ok(sentence.includes('Codex'), `${language}/${why} does not name the runner the person had: ${sentence}`)
      assert.ok(sentence.includes('Claude Code'), `${language}/${why} does not name what runs instead: ${sentence}`)
      // The release's test: after reading it, does the person know which screen to open?
      assert.ok(sentence.includes(names.where), `${language}/${why} does not say where to go: ${sentence}`)
    }
  }
})

test('the three causes do not collapse into one sentence - the card\'s negative proof', () => {
  for (const language of ['zh-CN', 'en'] as const) {
    const sentences = (['engine-missing', 'engine-unavailable', 'model-gone'] as const).map((why) =>
      fallbackSentence({ engineId: 'codex', model: 'gpt-5', why }, names, language)
    )
    assert.equal(new Set(sentences).size, 3, `${language}: two causes read the same: ${sentences.join(' | ')}`)
  }
  // The model case is the one that has to mention the model, or it is indistinguishable from "missing".
  const gone = fallbackSentence({ engineId: 'codex', model: 'gpt-5', why: 'model-gone' }, names, 'zh-CN')
  assert.ok(gone.includes('gpt-5'), `model-gone does not name the model: ${gone}`)
})

test('the panel renders that record, and the old stand-in-only key is gone', () => {
  const panel = read('src/renderer/src/agent-panel.tsx')
  assert.match(panel, /agent\.fallbackFrom === undefined \? null/, 'the line is gated on the record, not on the boolean')
  assert.match(panel, /<FallbackNote[\s\S]{0,200}from=\{agent\.fallbackFrom\}/, 'the panel does not hand the record to its own line')

  // A deleted key that the panel keeps asking for renders "⟦missing:…⟧" on screen; a key nobody asks for
  // is dead copy. Both directions are failures, so the assertion is about both files at once.
  const catalog = read('src/renderer/src/messages.ts')
  assert.ok(!catalog.includes('agent.selectionProvisional'), 'messages.ts still carries the stand-in-only sentence')
  assert.ok(!panel.includes("t('agent.selectionProvisional'"), 'the panel still asks for the sentence that never named the runner')
})

test('the record is derived from the chat record, and nothing is reported when nothing fell back', () => {
  const chat = (engineId: string, model: string) => ({ engineId, model }) as unknown as Parameters<typeof provisionalFrom>[1]
  // Never chose: an empty engine is not a stand-in, so there is nothing to explain.
  assert.deepEqual(provisionalFrom(catalog, chat('', ''), 'gpt-4.1-mini'), {})
  // Still resolves: the same rule, one step later - a pair that runs is not a fallback.
  assert.deepEqual(provisionalFrom(catalog, chat('pi', 'gpt-4.1-mini'), 'x'), {})
  // A record written before a model was stored names the model that would have run, not an empty string.
  assert.deepEqual(provisionalFrom(catalog, chat('codex', ''), 'gpt-5'), {
    fallbackFrom: { engineId: 'codex', engineName: 'Codex', model: 'gpt-5', why: 'engine-unavailable' }
  })
})

test('main publishes the record beside the boolean, and the panel renders it', () => {
  const agent = read('src/agent/index.ts')
  // The boolean and the record are one fact in one branch; publishing one without the other is half a sentence.
  assert.match(
    agent,
    /session\.selectionProvisional \? \{ selectionProvisional: true, \.\.\.provisionalFrom\(session\.engineCatalog, session\.chat/,
    'the state stopped publishing the record next to the boolean'
  )
  const note = read('src/agent/fallback-note.ts')
  assert.match(note, /fallbackFromOf\(catalog, \{ engineId, model: \(chat\?\.model \?\? ''\) \|\| providerModel \}\)/, 'the record is not derived from the chat record')
})
