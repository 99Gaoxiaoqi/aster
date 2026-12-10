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
import test from 'node:test'

import { engineLabel, engineShortLabel, modelLabel } from '../src/renderer/src/engine-label'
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
    'agent.engineDefaultTag': '默认'
  })[key] ?? `⟦missing:${key}⟧`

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
