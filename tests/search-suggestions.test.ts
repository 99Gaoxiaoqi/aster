/**
 * @kind detection
 *
 * The address bar's suggestion parser and fetcher. What matters here is not that a good answer is understood
 * - it is what happens to every bad one: an HTML error page, a captcha, a truncated body, a hundred entries, a
 * network that never answers. None of those may reach the user as a broken address bar, and none may be
 * mistaken for "no suggestions exist".
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SUGGESTION_TIMEOUT_MS,
  fetchSuggestions,
  parseSuggestions,
  suggestEndpoint,
  type FetchLike
} from '../src/main/search-suggestions.js'
import { MIN_QUERY_LENGTH, SUGGESTION_LIMIT, worthSuggesting } from '../src/shared/search-suggest.js'

const list = (...phrases: string[]): string => JSON.stringify(phrases.map((phrase) => ({ phrase })))

/** A fetch that answers with a fixed body, plus the list of URLs it was asked for. */
const answering = (body: string, ok = true): { fetchImpl: FetchLike; calls: string[] } => {
  const calls: string[] = []
  const fetchImpl: FetchLike = async (url) => {
    calls.push(url)
    return { ok, text: async () => body }
  }
  return { fetchImpl, calls }
}

test('an answer is understood in the shape the engine sends', () => {
  assert.deepEqual(parseSuggestions(list('rust async', 'rust book'), 'rust'), ['rust async', 'rust book'])
})

test('the shape the live endpoint actually sends is understood too', () => {
  // Captured 2026-11-18 from https://duckduckgo.com/ac/?q=rust%20async&type=list - note it is `[echo, [phrases]]`
  // and the content type is application/javascript, not JSON. A parser written from the documentation returned
  // one entry, then dropped it as the echo, so the feature produced nothing while every test stayed green.
  const live =
    '["rust async",["rust async","rust async trait","rust async await","rust async book","rust async drop","rust async-std","rust async_trait","rust async closure"]]'
  assert.deepEqual(parseSuggestions(live, 'rust async'), [
    'rust async trait',
    'rust async await',
    'rust async book',
    'rust async drop',
    'rust async-std',
    'rust async_trait'
  ])
})

test('a broken body is nothing to show, not an exception', () => {
  // Every one of these has been returned by a real endpoint at some point: an error page, a captcha shell,
  // an empty 200, and a body cut off mid-transfer.
  for (const body of ['', '   ', '<html>captcha</html>', '{"phrase":"one"}', '[{"phrase":', 'null']) {
    assert.deepEqual(parseSuggestions(body, 'anything'), [], `body was: ${body}`)
  }
})

test('entries the user cannot act on are dropped', () => {
  const body = JSON.stringify([{ phrase: '' }, { phrase: '   ' }, { nope: 1 }, null, 42, { phrase: 'kept' }])
  assert.deepEqual(parseSuggestions(body, 'x'), ['kept'])
})

test('the query itself does not take a row', () => {
  assert.deepEqual(parseSuggestions(list('rust', 'rust async'), 'rust'), ['rust async'])
  assert.deepEqual(parseSuggestions(list('Rust', 'rust async'), 'rust'), ['rust async'], 'case does not matter')
})

test('duplicates collapse, keeping the first spelling', () => {
  assert.deepEqual(parseSuggestions(list('Rust book', 'rust book', 'RUST BOOK'), 'q'), ['Rust book'])
})

test('the limit is a limit, not a hope', () => {
  const many = list(...Array.from({ length: 40 }, (_, i) => `suggestion ${i}`))
  assert.equal(parseSuggestions(many, 'q').length, SUGGESTION_LIMIT)
  assert.equal(parseSuggestions(many, 'q', 2).length, 2)
  assert.deepEqual(parseSuggestions(many, 'q', 0), [], 'zero means none, not unlimited')
})

test('the request encodes what a URL cannot carry raw', () => {
  const endpoint = suggestEndpoint('a & b #tag')
  assert.ok(endpoint.includes('a%20%26%20b%20%23tag'), endpoint)
  assert.ok(!endpoint.includes('&b'), 'a raw ampersand would start a second parameter')
})

test('an address is not a search, so the engine is not asked', () => {
  for (const input of ['https://example.com', 'example.com', 'localhost:3000', 'aster://history']) {
    assert.equal(worthSuggesting(input), false, `should not ask about: ${input}`)
  }
})

test('a one-character query is not worth a round trip per keystroke', () => {
  assert.equal(worthSuggesting('a'), false)
  assert.equal(worthSuggesting('  a  '), false)
  assert.equal(worthSuggesting('ab'), true)
  assert.equal(MIN_QUERY_LENGTH, 2)
})

test('what Enter will search is what gets suggestions', () => {
  assert.equal(worthSuggesting('rust async book'), true)
  assert.equal(worthSuggesting('怎么 修 风扇'), true)
})

test('the fetch never throws, whatever the network does', async () => {
  const failures: FetchLike[] = [
    async () => {
      throw new Error('ENOTFOUND')
    },
    async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    },
    async () => ({ ok: false, text: async () => 'error' }),
    async () => ({
      ok: true,
      text: async () => {
        throw new Error('body died mid-transfer')
      }
    })
  ]
  for (const impl of failures) {
    assert.deepEqual(await fetchSuggestions(impl, 'rust async', { signal: null }), [])
  }
})

test('a good answer is passed through, and an address is never requested', async () => {
  // The first phrase equals what the user typed, so the echo rule drops it - the remaining row is what
  // actually reaches the list. Writing this as ['rust async', 'rust book'] was my mistake: the parser was
  // right and the expectation was not, which is why the assertion names the rule it is exercising.
  const good = answering(list('rust async', 'rust book'))
  assert.deepEqual(await fetchSuggestions(good.fetchImpl, 'rust async', { signal: null }), ['rust book'])
  assert.equal(good.calls.length, 1)

  // The renderer already refuses to ask; this refuses to spend the request anyway, because a caller that
  // forgets the first check must not turn typing into one request per keystroke.
  const unused = answering(list('noise'))
  assert.deepEqual(await fetchSuggestions(unused.fetchImpl, 'example.com', { signal: null }), [])
  assert.equal(unused.calls.length, 0, 'an address must not reach the engine')
})

test('the budget is short enough to be invisible and long enough to arrive', () => {
  // Under a second: a suggestion that lands later flickers in a list the user is already reading.
  assert.ok(SUGGESTION_TIMEOUT_MS <= 1000)
  assert.ok(SUGGESTION_TIMEOUT_MS >= 300, 'too short would drop answers on a slow but working connection')
})
