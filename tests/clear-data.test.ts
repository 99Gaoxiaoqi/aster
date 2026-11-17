/**
 * @kind detection
 *
 * Clearing, as policy rather than as clicking.
 *
 * The failure this guards against is not "deleted the wrong file" - it is "said it cleared something
 * it did not, or cleared something nobody selected". So the selection is sanitized before the caller
 * acts on it, unknown words come back as unknown rather than being dropped, and a count of 0 has one
 * meaning only.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CLEAR_COPY,
  CLEAR_KINDS,
  megabytes,
  sanitizeSelection,
  summarize,
  type ClearCounts
} from '../src/shared/clear-data.js'

test('every kind has copy, and the copy says what it costs', () => {
  for (const kind of CLEAR_KINDS) {
    const labels = CLEAR_COPY[kind]
    assert.ok(labels.title.length > 0, `${kind} has no title`)
    assert.ok(labels.cost.length > 8, `${kind} does not say what is lost`)
  }
  // Cookies are the expensive one, and the sentence has to admit it.
  assert.match(CLEAR_COPY.cookies.cost, /退出登录/)
})

test('a selection is deduplicated and put in the canonical order', () => {
  assert.deepEqual(sanitizeSelection(['cache', 'history', 'cache']).kinds, ['history', 'cache'])
  assert.deepEqual(sanitizeSelection(['history']).kinds, ['history'])
  assert.deepEqual(sanitizeSelection([]).kinds, [])
})

test('an unknown word is reported, not silently ignored', () => {
  // `cookie` (singular) would otherwise clear nothing and look like a browser with nothing to clear.
  const result = sanitizeSelection(['cookie', 'history', 42])
  assert.deepEqual(result.kinds, ['history'])
  assert.deepEqual(result.unknown, ['cookie', '42'])
})

test('a selection that is not an array clears nothing', () => {
  for (const input of [undefined, null, 'history', 7, { kind: 'history' }]) {
    assert.deepEqual(sanitizeSelection(input), { kinds: [], unknown: [] }, `accepted ${JSON.stringify(input)}`)
  }
})

test('the summary is built from the counts it was given, including zero', () => {
  const counts: ClearCounts = { history: 12, activity: 0, cookies: 3, cache: 148 }
  assert.equal(summarize([], counts), '什么都没选。')
  const line = summarize(['history', 'activity'], counts)
  assert.match(line, /浏览历史：12 条/)
  assert.match(line, /活动记录：0 条/, 'a zero count must still be shown, not omitted')
  const cache = summarize(['cache'], counts)
  assert.match(cache, /148 MB/)
})

test('megabytes is a whole number, and a byte of cache is not "0 MB"', () => {
  assert.equal(megabytes(0), 0)
  assert.equal(megabytes(-5), 0)
  assert.equal(megabytes(Number.NaN), 0)
  assert.equal(megabytes(1024 * 1024 * 148.4), 148)
  // Rounding down to 0 would read as "no cache", which is a different claim.
  assert.equal(megabytes(2048), 1)
})
