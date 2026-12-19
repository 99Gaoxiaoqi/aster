/**
 * @kind regression
 *
 * The composer menu after #60 scope 2: one engine's models at a time.
 *
 * The failure this guards is specific and was the old shape: four engines' model lists printed
 * together, so every model of every runner competed on one screen. The first page may name exactly
 * one engine; the others exist only behind 「换个引擎」, and that list never contains the engine
 * already shown. `menuModelsEngine` / `menuOtherEngines` are the rule; the source assertions below
 * keep the component from bypassing it.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import type { EngineInfo } from '../src/shared/engines'
import { CLAUDE_MODELS } from '../src/agent/cli-detect'
import {
  FIRST_ENGINE_MENU_PAGE,
  menuModelsEngine,
  menuOtherEngines,
  modelRowTag
} from '../src/shared/engine-menu'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const source = (): string =>
  readFileSync(join(root, 'src/renderer/src/agent-panel.tsx'), 'utf8').replace(/\r\n/g, '\n')

const model = (id: string, isDefault = false) => ({ id, name: id, effortLevels: [], ...(isDefault ? { isDefault } : {}) })

const catalog: EngineInfo[] = [
  { id: 'pi', name: 'pi', state: 'ready', supportsImages: true, models: [model('gpt-4.1-mini', true)] },
  {
    id: 'claude-code',
    name: 'claude-code',
    state: 'ready',
    supportsImages: false,
    models: [model('default', true), model('sonnet')]
  },
  { id: 'direct', name: 'Direct', state: 'needs-config', reason: 'Connect a model and key first.', supportsImages: false, models: [] },
  { id: 'codex', name: 'codex', state: 'unavailable', reason: 'exited with 1', supportsImages: false, models: [] }
]

test('the first page can only resolve to the engine the conversation runs on', () => {
  assert.equal(menuModelsEngine(catalog, 'pi', FIRST_ENGINE_MENU_PAGE)?.id, 'pi')
  assert.equal(
    menuModelsEngine(catalog, 'pi', { kind: 'models', engineId: 'claude-code' })?.id,
    'claude-code'
  )
  // The engine picker has no model list of its own.
  assert.equal(menuModelsEngine(catalog, 'pi', { kind: 'engines' }), undefined)
})

test('换个引擎 offers only usable engines, and never the current one', () => {
  assert.deepEqual(
    menuOtherEngines(catalog, 'pi').map((engine) => engine.id),
    ['claude-code'],
    'the current, the needs-config and the unavailable engines must not be offered'
  )
  assert.deepEqual(
    menuOtherEngines(catalog, 'claude-code').map((engine) => engine.id),
    ['pi']
  )
})

test('the menu renders one engine at a time, and other engines only behind 换个引擎', () => {
  const panel = source()
  // Gate for the old shape: the four-groups map must not come back. If it does, the other engines
  // appear on the first page and this assertion is what says so.
  assert.doesNotMatch(panel, /\(agent\.engines \?\? \[\]\)\.map\(\(engine\) =>/, 'the first page lists every engine again')
  assert.match(panel, /engineModelRows\(menuEngine, engineMenuPage\.engineId === null\)/)
  // The only map over otherEngines is inside the engine-picker branch.
  const pickerStart = panel.indexOf("{engineMenuPage.kind === 'engines' ? (")
  const pickerEnd = panel.indexOf(') : (', pickerStart)
  assert.ok(pickerStart > 0 && pickerEnd > pickerStart)
  const picker = panel.slice(pickerStart, pickerEnd)
  assert.match(picker, /\{otherEngines\.map\(\(engine\) => \(/)
  assert.equal(panel.match(/\{otherEngines\.map\(/g)?.length, 1)
})

test('the first page has 换个引擎 and the menu has a way into Settings › Agent', () => {
  const panel = source()
  assert.match(panel, /t\('agent\.engineSwitchTo'\)/)
  assert.match(panel, /t\('agent\.engineMenuBack'\)/)
  assert.match(panel, /t\('agent\.engineManage'\)/)
  assert.match(panel, /openSettings\('agent', 'agent\.engine'\)/)
  // The dialog must land on the requested section, not whichever pane it showed last.
  const settings = readFileSync(join(root, 'src/renderer/src/settings.tsx'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(settings, /consumeSettingsSection\(\)/)
})

test('the default row never also says 上次, and other rows still do', () => {
  // Claude Code: its default model is named 「默认」, so a 「上次」 tag on it reads as two tags.
  assert.equal(modelRowTag(CLAUDE_MODELS[0], 'default'), null, 'the 默认 row must not also carry 上次')
  assert.equal(modelRowTag(CLAUDE_MODELS[1], 'sonnet'), 'last', 'Sonnet is where 上次 changes a choice')
  assert.equal(modelRowTag(CLAUDE_MODELS[2], 'sonnet'), null)

  // Aster: the default model has a real id and carries 「默认」; non-default rows keep 「上次」.
  const piDefault = model('deepseek-v4.1-flash', true)
  const piOther = model('glm-4.6')
  assert.equal(modelRowTag(piDefault, piDefault.id), 'default')
  assert.equal(modelRowTag(piOther, piOther.id), 'last', 'turning 上次 off everywhere must red this')
  assert.equal(modelRowTag(piOther, undefined), null)
})

test('the row tag comes from one rule, not an inline condition', () => {
  const panel = source()
  assert.match(panel, /const tag = modelRowTag\(model, lastUsedModels\?\.\[engine\.id\]\)/)
  assert.doesNotMatch(panel, /const lastUsed = lastUsedModels\?\.\[engine\.id\] === model\.id/)
})

test('a running reply blocks the switching rows and keeps the note above them', () => {
  const panel = source()
  const note = panel.indexOf("{t('agent.engineSwitchAfterReply')}")
  const firstPage = panel.indexOf('engineMenuPage.kind')
  assert.ok(note > 0 && firstPage > note, 'the note is no longer above the list')
  assert.match(panel, /disabled=\{engine\.state !== 'ready' \|\| switchBlocked\}/)
  assert.match(panel, /disabled=\{switchBlocked\}/)
  assert.match(panel, /disabled=\{switchBlocked\}\n\s+key=\{level\}/)
})
