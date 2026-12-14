/**
 * @kind behavior
 *
 * One provider fact, named twice only when the two names answer different questions.
 *
 * The counterexample is the card: base URL and key without a model can address a request for a page
 * translation, but it cannot start a built-in provider turn. A single `configured` that quietly accepted it
 * would enable the composer and then fail on send; a single `ready` that required a model would hide
 * a translation model the person explicitly chose. The names below make that difference visible.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { providerConfigured, providerTransportReady } from '../src/shared/provider-readiness.js'
import { translationModels } from '../src/main/translate.js'
import type { ProviderConfig } from '../src/shared/types.js'

const provider = (patch: Partial<ProviderConfig> = {}): ProviderConfig => ({
  baseUrl: 'https://provider.example',
  apiKey: 'secret',
  model: 'model-a',
  protocol: 'openai-chat',
  supportsImages: false,
  ...patch
})

test('agent readiness requires the model; transport readiness does not', () => {
  assert.equal(providerConfigured(provider()), true)
  assert.equal(providerTransportReady(provider()), true)

  const noModel = provider({ model: '   ' })
  assert.equal(providerConfigured(noModel), false, 'a model-less provider was called built-in-ready')
  assert.equal(providerTransportReady(noModel), true, 'base URL + key stopped being transport-ready')

  assert.equal(providerConfigured(provider({ apiKey: '' })), false)
  assert.equal(providerConfigured(provider({ baseUrl: ' ' })), false)
  assert.equal(providerConfigured(undefined), false)
})

test('the model-less counterexample has no translation model unless one was chosen', () => {
  assert.deepEqual(translationModels(undefined, ''), [])
  assert.deepEqual(translationModels({ engineId: '', model: '' }, ''), [])
  assert.deepEqual(translationModels({ engineId: 'pi', model: 'translate-a' }, ''), ['translate-a'])
})

test('the stores and the agent use the same configured function', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'ASTER_REPO_ROOT is required for the wiring assertion')
  const settings = readFileSync(path.join(root, 'src/main/settings-store.ts'), 'utf8')
  const agent = readFileSync(path.join(root, 'src/agent/index.ts'), 'utf8')
  const main = readFileSync(path.join(root, 'src/main/index.ts'), 'utf8')
  // #151 cut 1 moved the translate/recall provider readers into page-services.ts; these assertions
  // are about which fact each reader names, not about which file holds it.
  const pageServices = readFileSync(path.join(root, 'src/main/page-services.ts'), 'utf8')

  assert.match(settings, /isConfigured\(\): boolean \{\r?\n    return providerConfigured\(this\.data\.provider\)/, 'SettingsStore has a second configured rule')
  assert.match(agent, /configured: providerConfigured\(provider\)/, 'agent state has a second configured rule')
  const wiring = main + pageServices
  assert.match(wiring, /providerTransportReady\(provider\)/, 'translation does not name its transport fact')
  assert.match(wiring, /providerConfigured\(provider\)/, 'recall does not require the configured model')
  const sourceFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name)
      return entry.isDirectory() ? sourceFiles(full) : /\.(ts|tsx)$/.test(entry.name) ? [full] : []
    })
  const oldName = 'provider' + 'Ready'
  const hits = sourceFiles(path.join(root, 'src')).filter((file) => readFileSync(file, 'utf8').includes(oldName))
  assert.deepEqual(hits, [], `the old providerReady name survived in: ${hits.join(', ')}`)
})

test('nobody re-derives provider transport readiness in a private copy', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'ASTER_REPO_ROOT is required for the scan')
  const sourceFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name)
      return entry.isDirectory() ? sourceFiles(full) : /\.(ts|tsx)$/.test(entry.name) ? [full] : []
    })
  // A supplement, not the contract: it only sees a blank check of both provider fields written on one
  // line. The contract is that the three callers ask providerTransportReady; this catches the next
  // hand-written copy before it becomes a second source.
  const decision = /(===|!==)\s*''/
  const offenders = sourceFiles(path.join(root, 'src'))
    .filter((file) => !file.endsWith(path.join('shared', 'provider-readiness.ts')))
    .flatMap((file) =>
      readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => line.includes('apiKey') && line.includes('baseUrl') && line.includes('trim()') && decision.test(line))
        .map(({ line, index }) => `${path.relative(root, file)}:${index + 1}: ${line.trim()}`)
    )
  assert.deepEqual(offenders, [], `provider transport readiness re-derived by hand in: ${offenders.join(' | ')}`)
})
