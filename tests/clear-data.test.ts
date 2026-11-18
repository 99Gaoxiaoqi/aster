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
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { CLEAR_KINDS, megabytes, sanitizeSelection, summarize, type ClearCounts } from '../src/shared/clear-data.js'

// The shared module holds kinds, not words: the labels arrive from the caller, which is what lets the same
// table serve any language. These stubs stand in for the catalog, so the sentence shape stays under test.
const label = (kind: string): string => `[${kind}] {count}`
const EMPTY = 'nothing selected'

test('the shared module carries kinds, not copy', () => {
  // The conversion's whole point: no user-facing sentence lives here any more, so this file cannot decide the
  // language the reader gets. If copy ever comes back, this test is where it shows up.
  const source = readFileSync('src/shared/clear-data.ts', 'utf8')
  const codeLines = source
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim()
      return !(trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))
    })
  assert.deepEqual(
    codeLines.filter((line) => /[\u4e00-\u9fff]/.test(line)),
    [],
    'a Chinese sentence on a code line means the copy moved back into the shared table'
  )
  assert.equal(CLEAR_KINDS.length, 4, 'the kinds themselves are data and stay')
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
  assert.equal(summarize([], counts, label, EMPTY), EMPTY, 'the empty sentence is supplied too')
  const line = summarize(['history', 'activity'], counts, label, EMPTY)
  assert.match(line, /\[history\] 12/, line)
  assert.match(line, /\[activity\] 0/, 'a zero count must still be shown, not omitted: ' + line)
  assert.ok(line.includes('; '), 'kinds are separated, so two counts cannot read as one number')
  const cache = summarize(['cache'], counts, label, EMPTY)
  assert.match(cache, /\[cache\] 148/)
})

test('megabytes is a whole number, and a byte of cache is not "0 MB"', () => {
  assert.equal(megabytes(0), 0)
  assert.equal(megabytes(-5), 0)
  assert.equal(megabytes(Number.NaN), 0)
  assert.equal(megabytes(1024 * 1024 * 148.4), 148)
  // Rounding down to 0 would read as "no cache", which is a different claim.
  assert.equal(megabytes(2048), 1)
})
