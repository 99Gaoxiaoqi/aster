/**
 * @kind regression
 *
 * Provider model discovery: the list a provider returns is a convenience in front of a working
 * configuration, so every failure mode here must end at "the configured model, unchanged". The
 * cache is part of the contract too - a settings page opened twice must not pay the network twice -
 * and so is the timeout: a proxy that holds the connection is the case that used to leave a picker
 * loading forever.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { ProviderConfig } from '../src/shared/types'
import {
  discoverProviderModels,
  forgetDiscoveredModels,
  modelsEndpoint,
  modelsHeaders,
  parseModelList
} from '../src/agent/model-discovery'

const provider = (overrides: Partial<ProviderConfig> = {}): ProviderConfig => ({
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'secret',
  model: 'gpt-4.1-mini',
  protocol: 'openai-chat',
  supportsImages: true,
  ...overrides
})

const response = (body: unknown, ok = true) => ({
  ok,
  status: ok ? 200 : 500,
  json: async () => body
})

test('both wire shapes parse, duplicates and nameless entries are dropped', () => {
  const openai = parseModelList({
    data: [
      { id: 'gpt-4.1' },
      { id: 'gpt-4.1' },
      { id: '' },
      { id: 'o3', display_name: 'o3' },
      null,
      { id: 'reasoner', effort_levels: ['low', 'high'] }
    ]
  })
  assert.deepEqual(openai.map((model) => model.id), ['gpt-4.1', 'o3', 'reasoner'])
  assert.equal(openai[1]?.name, 'o3')
  assert.deepEqual(openai[2]?.effortLevels, ['low', 'high'])
  assert.deepEqual(parseModelList([{ id: 'plain' }]).map((model) => model.id), ['plain'])
  assert.deepEqual(parseModelList({ nope: true }), [])
})

test('the endpoint and headers follow the provider protocol', () => {
  assert.equal(modelsEndpoint('https://api.example.com/v1/'), 'https://api.example.com/v1/models')
  assert.equal(modelsHeaders(provider()).authorization, 'Bearer secret')
  const anthropic = modelsHeaders(provider({ protocol: 'anthropic-messages' }))
  assert.equal(anthropic['x-api-key'], 'secret')
  assert.equal(anthropic['anthropic-version'], '2023-06-01')
})

test('a successful list is cached, and `fresh` asks again', async () => {
  forgetDiscoveredModels()
  let calls = 0
  const fetch = async () => {
    calls += 1
    return response({ data: [{ id: 'gpt-4.1' }] })
  }
  const now = () => 1_000
  const first = await discoverProviderModels(provider(), { fetch, now })
  const second = await discoverProviderModels(provider(), { fetch, now: () => 1_001 })
  assert.equal(calls, 1, 'the second look within five minutes is the first one')
  assert.deepEqual(second, first)
  await discoverProviderModels(provider(), { fetch, now, fresh: true })
  assert.equal(calls, 2)
  forgetDiscoveredModels()
})

test('a failed endpoint or a timeout is an empty list, never a throw', async () => {
  forgetDiscoveredModels()
  const failed = await discoverProviderModels(provider(), {
    fetch: async () => response({}, false),
    now: () => 0
  })
  assert.deepEqual(failed, [])

  const timedOut = await discoverProviderModels(provider(), {
    timeoutMs: 20,
    now: () => 0,
    fetch: async (_url, init) => {
      const { promise, reject } = Promise.withResolvers<never>()
      init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      return promise
    }
  })
  assert.deepEqual(timedOut, [], 'a hung proxy must not leave the picker loading')
  forgetDiscoveredModels()
})

test('a provider without a key is not asked at all', async () => {
  forgetDiscoveredModels()
  let calls = 0
  const models = await discoverProviderModels(provider({ apiKey: '' }), {
    fetch: async () => {
      calls += 1
      return response({ data: [{ id: 'x' }] })
    }
  })
  assert.deepEqual(models, [])
  assert.equal(calls, 0)
})

test('the same endpoint under another key does not reuse the previous account\'s list', async () => {
  forgetDiscoveredModels()
  const calls: string[] = []
  const fetch = async () => {
    calls.push('look')
    const models = calls.length === 1 ? [{ id: 'account-one' }] : [{ id: 'account-two' }]
    return response({ data: models })
  }
  const now = () => 1_000
  const first = await discoverProviderModels(provider({ apiKey: 'key-one' }), { fetch, now })
  const secondKey = await discoverProviderModels(provider({ apiKey: 'key-two' }), { fetch, now })
  assert.deepEqual(first.map((model) => model.id), ['account-one'])
  assert.deepEqual(secondKey.map((model) => model.id), ['account-two'], 'a credential change is a cache miss')
  assert.equal(calls.length, 2)

  const again = await discoverProviderModels(provider({ apiKey: 'key-two' }), { fetch, now })
  assert.deepEqual(again.map((model) => model.id), ['account-two'])
  assert.equal(calls.length, 2, 'the second key now has its own cache entry')
  forgetDiscoveredModels()
})
