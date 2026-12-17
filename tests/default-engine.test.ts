/**
 * @kind regression
 *
 * Where a new conversation starts, now that an engine can be chosen globally.
 *
 * The rule has a deliberate shape: with a default engine the open conversation is not consulted at
 * all, so the *second* New chat cannot pass by inheriting the first one. Without a default (`''`,
 * which is every settings file written before this existed) the inherited pair is returned unchanged,
 * so an upgrade moves nobody.
 *
 * The fallback paragraph is the card's other half: a default engine that cannot run right now keeps
 * `selectionProvisional`'s existing contract - run the fallback, report what ran, and do not write the
 * fallback over what was asked for. These tests pin the pair handed to that contract, not a new one.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { defaultModelOf, newChatSelection, planEngineSwitch, resolveStoredSelection } from '../src/shared/engines'
import type { EngineInfo } from '../src/shared/engines'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')

const model = (id: string, isDefault = false) => ({ id, name: id, effortLevels: [], ...(isDefault ? { isDefault } : {}) })

const catalog: EngineInfo[] = [
  {
    id: 'pi',
    name: 'pi',
    state: 'ready',
    supportsImages: true,
    models: [model('gpt-4.1-mini', true)]
  },
  {
    id: 'claude-code',
    name: 'claude-code',
    state: 'ready',
    supportsImages: false,
    models: [model('default', true), model('sonnet')]
  },
  {
    id: 'codex',
    name: 'codex',
    state: 'unavailable',
    reason: 'codex --version exited with 1',
    supportsImages: false,
    models: []
  }
]

test('no default engine keeps the pre-default inheritance, verbatim', () => {
  const inherited = { engineId: 'claude-code', model: 'sonnet', effort: 'high' }
  assert.deepEqual(newChatSelection(catalog, '', { pi: 'gpt-4.1-mini' }, inherited), inherited)
  assert.equal(newChatSelection(catalog, '', {}, null), null)
})

test('a default engine wins over the open conversation - the second New chat too', () => {
  const inherited = { engineId: 'pi', model: 'gpt-4.1-mini' }
  const first = newChatSelection(catalog, 'claude-code', { 'claude-code': 'sonnet' }, inherited)
  assert.deepEqual(first, { engineId: 'claude-code', model: 'sonnet' })
  // The second press sees the first chat as "inherited"; it must still come from the default.
  const second = newChatSelection(catalog, 'claude-code', { 'claude-code': 'sonnet' }, first)
  assert.deepEqual(second, { engineId: 'claude-code', model: 'sonnet' })
  // Changing the default moves the next chat without touching the previous one's pair.
  assert.deepEqual(newChatSelection(catalog, 'pi', { pi: 'gpt-4.1-mini' }, second), {
    engineId: 'pi',
    model: 'gpt-4.1-mini'
  })
})

test('an engine with no recorded model starts on its declared default row', () => {
  assert.deepEqual(newChatSelection(catalog, 'claude-code', {}, null), {
    engineId: 'claude-code',
    model: 'default'
  })
  // A last-used id the catalog no longer offers is the same answer, not a failed switch later.
  assert.deepEqual(newChatSelection(catalog, 'claude-code', { 'claude-code': 'opus' }, null), {
    engineId: 'claude-code',
    model: 'default'
  })
})

test('the declared default row wins even when it is not first in the list', () => {
  const engine: EngineInfo = {
    id: 'x',
    name: 'x',
    state: 'ready',
    supportsImages: false,
    models: [model('newer'), model('pinned', true)]
  }
  assert.equal(defaultModelOf(engine), 'pinned')
  assert.equal(defaultModelOf(undefined), '')
})

test('a default engine that cannot run keeps the pair, and the fallback is not a match', () => {
  const wanted = newChatSelection(catalog, 'codex', {}, null)
  assert.deepEqual(wanted, { engineId: 'codex', model: '' })
  const resolved = resolveStoredSelection(catalog, wanted ?? {})
  // What runs is a usable engine; `matched: false` is what stops the caller writing it as the choice.
  assert.equal(resolved.selection?.engineId, 'pi')
  assert.equal(resolved.matched, false)
})

test('an effort-only switch moves the chat, not the global pair', () => {
  const source = readFileSync(join(root, 'src/agent/index.ts'), 'utf8').replace(/\r\n/g, '\n')
  // `changed` is about the engine, so picking another thinking level on the same model inserts no
  // divider and does not touch the default engine.
  const plan = planEngineSwitch(catalog, 'pi', { engineId: 'pi', model: 'gpt-4.1-mini' }, 'idle')
  assert.ok(plan.ok)
  assert.equal(plan.changed, false)

  const switchEngine = source.slice(source.indexOf('function switchEngine('), source.indexOf('function listChats('))
  // The chat records model and effort together; nothing writes an effort into `engineModels`, whose
  // values are model ids (`Record<string, string>`), not pairs.
  assert.match(switchEngine, /\.\.\.\(next\.effort \? \{ effort: next\.effort \} : \{\}\)/)
  assert.match(switchEngine, /lastUsedModels = \{ \.\.\.lastUsedModels, \[next\.engineId\]: next\.model \}/)
})

test('#236 newChat asks the shared rule, applies it to the chat, and does not move the global default', () => {
  const source = readFileSync(join(root, 'src/agent/index.ts'), 'utf8').replace(/\r\n/g, '\n')
  const actions = readFileSync(join(root, 'src/agent/chat-actions.ts'), 'utf8').replace(/\r\n/g, '\n')
  const newChat = actions.slice(actions.indexOf('const newChat = async'), actions.indexOf('const openChat = async'))
  assert.match(
    newChat,
    /const start = newChatSelection\(host\.engineCatalog\(\), host\.defaultEngine\(\), host\.lastUsedModels\(\), inherited\)/,
    'newChat no longer asks the rule this file tests'
  )
  // The answer lands on the open chat and nowhere else. #236 moved the write behind the host's
  // patchRuntimeChat, so the literal assignment is gone; the three things this test is about - the rule
  // is asked, the answer is applied, the global pair does not move here - are still asserted.
  assert.match(newChat, /host\.patchRuntimeChat\(foreground, start\)/, 'the rule\'s answer must be applied to the chat')
  assert.doesNotMatch(newChat, /defaultEngine =/, 'newChat must not move the global default itself')

  const switchEngine = source.slice(source.indexOf('function switchEngine('), source.indexOf('function listChats('))
  const saved = switchEngine.indexOf('await applySelectionToLive(live, next)')
  const moved = switchEngine.indexOf('defaultEngine = next.engineId')
  assert.ok(saved > 0 && moved > saved, 'the default must move after the switch has landed')
  assert.match(switchEngine, /lastUsedModels = \{ \.\.\.lastUsedModels, \[next\.engineId\]: next\.model \}/)
})

test('the settings row offers the action only where it can run, and names the global choice', () => {
  const source = readFileSync(join(root, 'src/renderer/src/agent-engines-settings.tsx'), 'utf8').replace(
    /\r\n/g,
    '\n'
  )
  assert.match(source, /row\.state === 'ready' \?/)
  assert.match(source, /defaultEngine === row\.id \?/)
  assert.match(source, /t\('settings\.enginesDefault'\)/)
  assert.match(source, /t\('settings\.enginesDefaultHint'\)/)
  assert.match(source, /t\('settings\.enginesUse'\)/)
  assert.match(source, /newChatSelection\(engines \?\? \[\], engineId, engineModels, null\)/)
  assert.match(source, /\.switchEngine\(\{ engineId, model \}\)/)
  assert.match(source, /t\('settings\.enginesSwitchWhileRunning'\)/)
})
