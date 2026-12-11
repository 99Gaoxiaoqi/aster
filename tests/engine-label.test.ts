/**
 * @kind regression
 *
 * The engine's display name, the model name, and the "默认" mark on the model a fresh conversation
 * lands on.
 *
 * All three are product copy that used to be invisible: the pill showed only the model name, so a
 * conversation on a CLI and one on the built-in runner looked identical, and the menu had no way to
 * say which row a new conversation would start on. These assertions pin the facts the panel reads,
 * without a React tree.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { engineLabel, engineModelLine, engineShortLabel, modelLabel } from '../src/renderer/src/engine-label'
import { withConfiguredModel } from '../src/shared/engines'
import { CLAUDE_MODELS, CODEX_MODELS } from '../src/agent/cli-detect'

/** The four names as the catalogs spell them; a missing key is loud, like the real translator. */
const t = (key: string): string =>
  ({
    'agent.enginePi': 'Aster（默认）',
    'agent.engineDirect': 'Aster（直连）',
    'agent.enginePiShort': 'Aster',
    'agent.engineDirectShort': 'Aster·直连',
    'agent.engineClaude': 'Claude Code',
    'agent.engineCodex': 'Codex',
    'agent.engineDefaultTag': '默认',
    'chrome.notConnected': '未连接'
  })[key] ?? `⟦missing:${key}⟧`

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const source = (path: string): string =>
  readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n')

test('the four shipped engines get their full names for the menu', () => {
  assert.equal(engineLabel('pi', 'pi', t), 'Aster（默认）')
  assert.equal(engineLabel('direct', 'Direct', t), 'Aster（直连）')
  assert.equal(engineLabel('claude-code', 'Claude Code', t), 'Claude Code')
  assert.equal(engineLabel('codex', 'Codex', t), 'Codex')
})

test('the pill uses the short names, so four strings fit at 100%', () => {
  assert.equal(engineShortLabel('pi', 'pi', t), 'Aster')
  assert.equal(engineShortLabel('direct', 'Direct', t), 'Aster·直连')
  assert.equal(engineShortLabel('claude-code', 'Claude Code', t), 'Claude Code')
  assert.equal(engineShortLabel('codex', 'Codex', t), 'Codex')
})

test('an engine this build does not know falls back to the catalog name, then the id', () => {
  // A future engine is not hard-coded here: the catalog's name wins, and an empty name falls to the id.
  assert.equal(engineLabel('future-engine', 'Future Engine', t), 'Future Engine')
  assert.equal(engineLabel('future-engine', undefined, t), 'future-engine')
  assert.equal(engineLabel(undefined, undefined, t), '')
  assert.equal(engineShortLabel('future-engine', 'Future Engine', t), 'Future Engine')
})

test('the CLI default row is shown as 默认, and every other model keeps its own name', () => {
  // The catalog carries the CLI's English "Default"; the window is Chinese, so the row is localized.
  assert.equal(modelLabel({ id: 'default', name: 'Default' }, 'default', t), '默认')
  assert.equal(modelLabel({ id: 'sonnet', name: 'Sonnet' }, 'sonnet', t), 'Sonnet')
  // No catalog entry (discovery still running): the stored id is the fallback, unchanged.
  assert.equal(modelLabel(undefined, 'gpt-4.1-mini', t), 'gpt-4.1-mini')
})

test('the configured provider model is marked as the engine default', () => {
  const models = withConfiguredModel('deepseek-v4.1-flash', undefined, [])
  assert.equal(models.length, 1)
  assert.equal(models[0]?.id, 'deepseek-v4.1-flash')
  assert.equal(models[0]?.isDefault, true)
  // A discovered model that is not the configured one is an alternative, not the default.
  const withMore = withConfiguredModel('deepseek-v4.1-flash', [
    { id: 'deepseek-v4.1-flash', name: 'DeepSeek', effortLevels: [] },
    { id: 'other', name: 'Other', effortLevels: [] }
  ], [])
  assert.equal(withMore.find((model) => model.id === 'deepseek-v4.1-flash')?.isDefault, true)
  assert.notEqual(withMore.find((model) => model.id === 'other')?.isDefault, true)
})

test('each CLI offers exactly one default model, and it is the row named "default"', () => {
  for (const models of [CLAUDE_MODELS, CODEX_MODELS]) {
    const defaults = models.filter((model) => model.isDefault)
    assert.equal(defaults.length, 1)
    assert.equal(defaults[0]?.id, 'default')
  }
})

/**
 * The footer used to read `settings.provider.model` alone, so a conversation on Claude Code could sit
 * one line away from a pill naming the runner it was actually on. Both now go through
 * `engineModelLine`, and the three criteria below are the three ways that went wrong.
 */
const footer = (
  engineId: string | undefined,
  engineName: string | undefined,
  model: { id: string; name: string } | undefined,
  modelId: string
): string => engineModelLine(engineId, engineName, model, modelId, t('chrome.notConnected'), t)

const deepseek = { id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash' }
const glm = { id: 'glm-4.6', name: 'glm-4.6' }

test('criterion 1: on the built-in runner the footer reads what the pill reads, verbatim', () => {
  // The conversation runs glm-4.6 while the configured provider model is deepseek-v4.1-flash. Reading
  // the provider model here is exactly the defect: the footer would name a model nothing is running.
  assert.equal(footer('pi', 'pi', glm, 'glm-4.6'), 'Aster · glm-4.6')
  assert.equal(footer('pi', 'pi', deepseek, 'deepseek-v4.1-flash'), 'Aster · deepseek-v4.1-flash')
})

test('criterion 2: on a CLI the footer names the runner and its default row, never provider.model', () => {
  assert.equal(
    footer('claude-code', 'Claude Code', { id: 'default', name: 'Default' }, 'default'),
    'Claude Code · 默认'
  )
})

test('criterion 3: no conversation yet reads 未连接, even when provider.model has a value', () => {
  // `agent.model` is '' while the agent is not ready. The pill keeps the provider model (it is about
  // to land there); the footer must not, because it is describing what runs now.
  assert.equal(footer('pi', 'pi', undefined, ''), '未连接')
  assert.equal(footer(undefined, undefined, undefined, ''), '未连接')
})

test('the four (engine name x model) cells never render a dangling separator', () => {
  const cells = [
    { name: 'name + model', engineId: 'pi', engineName: 'pi', model: glm, modelId: 'glm-4.6', want: 'Aster · glm-4.6' },
    { name: 'name, no model', engineId: 'pi', engineName: 'pi', model: undefined, modelId: '', want: '未连接' },
    { name: 'no name, model', engineId: undefined, engineName: undefined, model: glm, modelId: 'glm-4.6', want: 'glm-4.6' },
    { name: 'no name, no model', engineId: undefined, engineName: undefined, model: undefined, modelId: '', want: '未连接' }
  ]
  for (const cell of cells) {
    const got = footer(cell.engineId, cell.engineName, cell.model, cell.modelId)
    assert.equal(got, cell.want, cell.name)
    // `Aster · ` and ` · x` were never readings - they were the template showing through.
    assert.doesNotMatch(got, /^[ 　·]|[ 　·]$/, `${cell.name} renders a dangling separator: ${JSON.stringify(got)}`)
  }
})

test('the pill keeps the exact strings its old template produced', () => {
  // Old template: `${engineShortLabel(...)} · ${modelLabel(currentModel, agent.model || provider.model || '', t)}`.
  // Pinned as literals so "we only moved it" is measured, not asserted. The `direct` row is the case
  // where the full name (Aster（直连）) and the short name (Aster·直连) differ on purpose.
  const pill = (engineId: string, engineName: string, model: { id: string; name: string }, modelId: string): string =>
    engineModelLine(engineId, engineName, model, modelId, '', t)
  assert.equal(pill('pi', 'pi', deepseek, 'deepseek-v4.1-flash'), 'Aster · deepseek-v4.1-flash')
  assert.equal(pill('claude-code', 'Claude Code', { id: 'default', name: 'Default' }, 'default'), 'Claude Code · 默认')
  assert.equal(pill('direct', 'Direct', glm, 'glm-4.6'), 'Aster·直连 · glm-4.6')
  assert.equal(pill('codex', 'Codex', { id: 'gpt-5', name: 'GPT-5' }, 'gpt-5'), 'Codex · GPT-5')
})

test('the footer and the pill both go through engineModelLine, and the footer never reads provider.model', () => {
  const chrome = source('src/renderer/src/chrome.tsx')
  const start = chrome.indexOf('className="foot-model"')
  assert.ok(start > 0, 'the footer button is gone')
  const end = chrome.indexOf('</button>', start)
  assert.ok(end > start)
  const button = chrome.slice(start, end)
  assert.match(button, /\{footModelText\}/, 'the footer must render the shared composition')
  // The line is longer than the button, so the model name is what gets cut. A fixed title would hide
  // the part that is no longer visible; the value is the only useful tooltip.
  assert.match(button, /title=\{footModelText\}/, 'the title must be the whole line, not a fixed label')
  assert.doesNotMatch(button, /chrome\.agentModel/, 'the fixed 「Agent 模型」 title is back')

  const declaration = chrome.slice(chrome.indexOf('const footModelText'), chrome.indexOf('const setSettingsOpen'))
  assert.match(declaration, /engineModelLine\(/, 'the footer must use the shared composition')
  assert.match(declaration, /agent\.model/, 'the footer must read the conversation model')
  assert.match(declaration, /t\('chrome\.notConnected'\)/, 'the no-model fallback is 未连接')
  assert.doesNotMatch(declaration, /settings\?\.provider\.model/, 'the footer must not read the configured provider model')

  const panel = source('src/renderer/src/agent-panel.tsx')
  assert.match(panel, /const currentPillText = engineModelLine\(/, 'the pill must delegate too')
  assert.match(panel, /<span className="model-name">\{currentPillText\}<\/span>/)
  // The old inline template must not come back: two copies of one sentence is how they drift.
  assert.doesNotMatch(panel, /\{currentPillLabel\} · \{currentModelLabel\}/)
})

test('the old footer (provider.model) is wrong in all three scenarios, and wrong the same way', () => {
  // What the footer rendered before: the configured provider model, with the engine name in front.
  const before = (engineId: string, engineName: string): string =>
    engineModelLine(engineId, engineName, undefined, 'deepseek-v4.1-flash', t('chrome.notConnected'), t)

  // 1. Aster running glm-4.6 - the footer named a model nothing was running.
  assert.notEqual(before('pi', 'pi'), footer('pi', 'pi', glm, 'glm-4.6'))
  // 2. Claude Code on its default row - the footer named the in-app runner instead.
  assert.notEqual(
    before('claude-code', 'Claude Code'),
    footer('claude-code', 'Claude Code', { id: 'default', name: 'Default' }, 'default')
  )
  // 3. No conversation yet - the footer named a model instead of 未连接.
  assert.notEqual(before('pi', 'pi'), footer('pi', 'pi', undefined, ''))

  // One string for three different facts is why it could not be right in any of them.
  assert.equal(before('pi', 'pi'), 'Aster · deepseek-v4.1-flash')
  assert.equal(before('claude-code', 'Claude Code'), 'Claude Code · deepseek-v4.1-flash')
})
