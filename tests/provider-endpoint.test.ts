/**
 * @kind regression
 *
 * One base URL, one endpoint per protocol - the table the owner's 404s were missing.
 *
 * The defect: the Anthropic runner appended `/v1/messages` while the translator appended `/messages` to
 * the same base URL. With the shipped default (`…/v1`) the runner asked for `/v1/v1/messages`; with a
 * gateway address ending in `/api` the translator asked for `/api/messages`. Filling in either shape
 * broke one feature, which is what "whichever I type, something 404s" meant in practice.
 *
 * The table below is the contract, one row per (base shape, protocol), including the gateway shapes the
 * owner actually used. Normalization is part of the contract, not a convenience: it is the migration for
 * profiles saved before this rule, so a stored `…/api` keeps working without being asked about.
 *
 * Also pinned: no call site outside `shared/provider-endpoint.ts` spells a provider path itself. That is
 * the failure mode returning - three copies of a rule that only agree by luck.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  DEFAULT_PROVIDER_BASE_URL,
  normalizeProviderBaseUrl,
  providerBaseWasAdjusted,
  providerEndpoint,
  providerModelsEndpoint
} from '../src/shared/provider-endpoint'
import { asterProviderBaseUrl as piBaseUrl } from '../src/agent/pi/runtime'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')

test('the same base URL gives one endpoint per protocol', () => {
  const table: ReadonlyArray<readonly [string, 'openai-chat' | 'anthropic-messages', string]> = [
    // The shipped shapes.
    ['https://api.openai.com/v1', 'openai-chat', 'https://api.openai.com/v1/chat/completions'],
    ['https://api.anthropic.com/v1', 'anthropic-messages', 'https://api.anthropic.com/v1/messages'],
    // The two shapes the owner tried, both of which used to 404 on one path.
    ['https://claude.jlcops.com/api', 'anthropic-messages', 'https://claude.jlcops.com/api/v1/messages'],
    ['https://claude.jlcops.com/api/v1', 'anthropic-messages', 'https://claude.jlcops.com/api/v1/messages'],
    // Trailing slashes and spaces are the same address.
    [' https://gateway.example/api/v1/// ', 'anthropic-messages', 'https://gateway.example/api/v1/messages'],
    ['https://gateway.example/api/v1/', 'openai-chat', 'https://gateway.example/api/v1/chat/completions'],
    // A gateway's own version segment is a version segment.
    ['https://gateway.example/api/v3', 'openai-chat', 'https://gateway.example/api/v3/chat/completions']
  ]
  for (const [base, protocol, expected] of table) {
    assert.equal(providerEndpoint(base, protocol), expected, `${base} as ${protocol}`)
  }
})

test('normalization is the migration: no version segment means /v1, and nothing else moves', () => {
  assert.equal(normalizeProviderBaseUrl('https://claude.jlcops.com/api'), 'https://claude.jlcops.com/api/v1')
  assert.equal(normalizeProviderBaseUrl('https://api.openai.com/v1'), DEFAULT_PROVIDER_BASE_URL)
  assert.equal(normalizeProviderBaseUrl('https://api.anthropic.com/v1/'), 'https://api.anthropic.com/v1')
  assert.equal(normalizeProviderBaseUrl('  https://host/api/v2  '), 'https://host/api/v2', 'a gateway version is kept')
  assert.equal(normalizeProviderBaseUrl(''), '', 'an empty address stays empty; it is "not configured"')
})

test('the model list follows the same base URL rule', () => {
  assert.equal(providerModelsEndpoint('https://api.openai.com/v1'), 'https://api.openai.com/v1/models')
  assert.equal(providerModelsEndpoint('https://host/api'), 'https://host/api/v1/models')
})

test('no call site spells a provider path itself', () => {
  // Both literals were the shape of the defect: a path written next to a URL instead of derived from it.
  const files = [
    'src/agent/engines/direct.ts',
    'src/main/translate.ts',
    'src/agent/model-discovery.ts'
  ]
  for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8')
    assert.doesNotMatch(source, /\/v1\/messages/, `${file} builds the version into the Anthropic path again`)
    assert.doesNotMatch(source, /`\$\{[^}]+\}\/chat\/completions`/, `${file} spells the chat path itself`)
  }
})

test('each of the three call sites goes through the shared functions', () => {
  const direct = readFileSync(join(root, 'src/agent/engines/direct.ts'), 'utf8')
  const translate = readFileSync(join(root, 'src/main/translate.ts'), 'utf8')
  const discovery = readFileSync(join(root, 'src/agent/model-discovery.ts'), 'utf8')
  assert.match(direct, /providerEndpoint\(provider\.baseUrl, 'openai-chat'\)/)
  assert.match(direct, /providerEndpoint\(provider\.baseUrl, 'anthropic-messages'\)/)
  assert.match(translate, /providerEndpoint\(baseUrl, protocol\)/)
  assert.match(discovery, /providerModelsEndpoint\(baseUrl\)/)
})

test('the settings notice fires only when the version was actually added', () => {
  // An address the app rewrites has to say so; the same address with a trailing slash has not changed.
  assert.equal(providerBaseWasAdjusted('https://claude.jlcops.com/api'), true)
  assert.equal(providerBaseWasAdjusted('https://api.openai.com/v1'), false)
  assert.equal(providerBaseWasAdjusted('https://api.openai.com/v1/'), false)
  assert.equal(providerBaseWasAdjusted('https://gateway.example/api/v3'), false)
  assert.equal(providerBaseWasAdjusted(''), false)
})

test('settings shows the endpoint the app will actually request', () => {
  const settings = readFileSync(join(root, 'src/renderer/src/provider-settings.tsx'), 'utf8')
  // The live protocol decides the path: switching OpenAI/Anthropic has to change the line without saving.
  assert.match(settings, /providerEndpoint\(trimmedBaseUrl, protocol\)/)
  assert.match(settings, /t\('provider\.resolvedEndpoint'/)
  assert.match(settings, /providerBaseWasAdjusted\(trimmedBaseUrl\)/)
})

test('the pi runner gets the base shape each SDK appends its own version-prefixed path to', () => {
  // pi-ai's Anthropic adapter (Anthropic SDK) appends /v1/messages itself; its OpenAI adapter (OpenAI SDK)
  // appends only /chat/completions to a base that already ends at /v1. One stored base cannot serve both.
  assert.equal(piBaseUrl({ baseUrl: 'https://host/api/v1', protocol: 'anthropic-messages' }), 'https://host/api')
  assert.equal(piBaseUrl({ baseUrl: 'https://api.anthropic.com/v1', protocol: 'anthropic-messages' }), 'https://api.anthropic.com')
  assert.equal(piBaseUrl({ baseUrl: 'https://host/api', protocol: 'anthropic-messages' }), 'https://host/api')
  assert.equal(piBaseUrl({ baseUrl: 'https://host/api/v1', protocol: 'openai-chat' }), 'https://host/api/v1')
  assert.equal(piBaseUrl({ baseUrl: 'https://host/api', protocol: 'openai-chat' }), 'https://host/api/v1')

  // Positive control: the model must be built through it, not with the stored base inline.
  const runtime = readFileSync(join(root, 'src/agent/pi/runtime.ts'), 'utf8')
  assert.match(runtime, /asterProviderBaseUrl\(provider\)/, 'the pi model no longer uses the per-protocol base')
})
