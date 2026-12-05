/**
 * @kind detection
 *
 * The search provider rules that decide what leaves the machine and what the model reads.
 *
 * Everything here is offline: the two services differ in their request body and in which field holds
 * the summary, and both of those are the kind of detail that is wrong in a way no UI test notices -
 * the search simply returns nothing useful.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  chosenSearchProvider,
  clampResultCount,
  clampSearchQuery,
  parseSearchResults,
  sanitizeSearchFile,
  searchConfigOf,
  searchEndpoint,
  searchRequestBody,
  searchStateOf
} from '../src/shared/search'
import { SearchStore } from '../src/main/search-store'

test('an unknown provider in the file falls back instead of becoming a request', () => {
  assert.equal(chosenSearchProvider({}), 'deepseek')
  assert.equal(chosenSearchProvider({ provider: 'native' as never }), 'deepseek')
  assert.equal(chosenSearchProvider({ provider: 'perplexity' }), 'perplexity')
})

test('keys for services this build does not have are dropped, and keys are trimmed', () => {
  const file = sanitizeSearchFile({
    provider: 'perplexity',
    keys: { perplexity: '  pplx-key  ', deepseek: '', native: 'other-key' }
  })
  assert.deepEqual(file, { provider: 'perplexity', keys: { perplexity: 'pplx-key' } })
  assert.deepEqual(sanitizeSearchFile('not an object'), {})
  assert.deepEqual(sanitizeSearchFile({ keys: ['pplx-key'] }), {})
})

test('availability follows the chosen service, not "any key exists"', () => {
  const state = searchStateOf({ provider: 'perplexity', keys: { deepseek: 'ds' } })
  assert.equal(state.provider, 'perplexity')
  assert.equal(state.available, false, 'a DeepSeek key must not make Perplexity search look ready')
  assert.deepEqual(
    state.providers,
    [
      { id: 'deepseek', connected: true },
      { id: 'perplexity', connected: false }
    ]
  )
  assert.equal(searchConfigOf({ provider: 'perplexity', keys: { deepseek: 'ds' } }), null)
  assert.deepEqual(searchConfigOf({ provider: 'perplexity', keys: { perplexity: 'p' } }), {
    provider: 'perplexity',
    key: 'p'
  })
})

test('each service receives its own request shape', () => {
  assert.equal(searchEndpoint('deepseek'), 'https://api.deepseek.com/v1/tools/search')
  assert.equal(searchEndpoint('perplexity'), 'https://api.perplexity.ai/search')
  assert.deepEqual(searchRequestBody('deepseek', 'aster browser', 5), { query: 'aster browser', count: 5 })
  assert.deepEqual(searchRequestBody('perplexity', 'aster browser', 5), {
    query: 'aster browser',
    max_results: 5
  })
})

test('a query is cut to the limit the service documents, not to a shared guess', () => {
  const long = 'x'.repeat(1_000)
  assert.equal(clampSearchQuery('deepseek', long).length, 128)
  assert.equal(clampSearchQuery('perplexity', long).length, 400)
  assert.equal(clampSearchQuery('deepseek', '  spaced  '), 'spaced')
  assert.equal(clampResultCount(undefined), 8)
  assert.equal(clampResultCount(0), 1)
  assert.equal(clampResultCount(500), 20)
  assert.equal(clampResultCount(Number.NaN), 8)
})

test('DeepSeek summaries and Perplexity snippets both arrive as `snippet`, and bad rows are dropped', () => {
  const deepseek = parseSearchResults('deepseek', {
    results: [
      { title: 'A', url: 'https://a.test/', summary: 'from summary', snippet: 'ignored' },
      { title: 'B', url: 'https://b.test/', snippet: 'legacy field' },
      { title: 'No url', url: 'not-a-url' },
      null
    ]
  })
  assert.deepEqual(
    deepseek.map((row) => [row.title, row.url, row.snippet]),
    [
      ['A', 'https://a.test/', 'from summary'],
      ['B', 'https://b.test/', 'legacy field']
    ]
  )

  const perplexity = parseSearchResults('perplexity', {
    results: [{ url: 'https://c.test/page', snippet: 'pplx text', date: '2026-01-02' }]
  })
  assert.equal(perplexity[0]?.title, 'https://c.test/page', 'a missing title falls back to the URL')
  assert.equal(perplexity[0]?.snippet, 'pplx text')
  assert.equal(perplexity[0]?.date, '2026-01-02')
})

test('a non-JSON error body is an empty result list, not a crash', () => {
  assert.deepEqual(parseSearchResults('deepseek', null), [])
  assert.deepEqual(parseSearchResults('deepseek', '<html>error</html>'), [])
  assert.deepEqual(parseSearchResults('perplexity', { results: {} }), [])
})

test('the store persists the choice, and a saved key reaches the agent config', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aster-search-'))
  const file = path.join(directory, 'search.json')
  try {
    const store = new SearchStore(file)
    assert.equal(store.config(), null, 'a fresh install has no search tool')
    store.connect('deepseek', '  ds-key  ')
    assert.deepEqual(store.config(), { provider: 'deepseek', key: 'ds-key' })
    store.setProvider('perplexity')
    assert.equal(store.config(), null, 'switching to a service with no key removes the tool again')
    store.connect('perplexity', 'pplx')
    assert.deepEqual(store.config(), { provider: 'perplexity', key: 'pplx' })

    // A second store reads the file rather than the first one's memory.
    const reread = new SearchStore(file)
    const state = reread.state()
    assert.equal(state.provider, 'perplexity')
    assert.equal(state.available, true)
    assert.deepEqual(store.disconnect('perplexity').available, false)
    assert.deepEqual(new SearchStore(file).state().providers.find((entry) => entry.id === 'perplexity'), {
      id: 'perplexity',
      connected: false
    })
    assert.match(readFileSync(file, 'utf8'), /ds-key/, 'the other service key is kept')
    assert.ok((statSync(file).mode & 0o777) !== 0, 'the file exists and is readable by its owner')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('an empty key is refused rather than saved as "connected"', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aster-search-'))
  try {
    const store = new SearchStore(path.join(directory, 'search.json'))
    assert.throws(() => store.connect('deepseek', '   '), /Enter a key/)
    assert.equal(store.config(), null)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('disconnecting the only key really removes it, and the tool goes with it', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aster-search-'))
  try {
    const file = path.join(directory, 'search.json')
    const store = new SearchStore(file)
    store.connect('deepseek', 'only-key')
    assert.equal(store.state().available, true)
    assert.equal(store.disconnect('deepseek').available, false)
    assert.equal(new SearchStore(file).config(), null)
    assert.doesNotMatch(readFileSync(file, 'utf8'), /only-key/, 'the deleted key is not left in the file')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
