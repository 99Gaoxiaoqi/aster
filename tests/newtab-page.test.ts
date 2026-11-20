/**
 * @kind detection
 *
 * Reading the blob the main process injects into the new-tab document. The interesting cases are the bad ones:
 * a missing blob, a blob with numbers where strings belong, and a blob that is simply not an object. This is
 * the first screen a person sees, so every one of those has to draw a usable page rather than throw.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { readInjectedData } from '../src/renderer/src/newtab-data.js'

test('a well-formed blob becomes the model input', () => {
  const data = readInjectedData({
    closed: [{ url: 'https://a.example', title: 'A' }],
    frequent: [{ url: 'https://b.example', title: 'B', visitCount: 7 }]
  })
  assert.deepEqual(data.closed, [{ url: 'https://a.example', title: 'A' }])
  assert.deepEqual(data.frequent, [{ url: 'https://b.example', title: 'B', visitCount: 7 }])
})

test('a missing blob is a fresh profile, not a crash', () => {
  for (const value of [undefined, null, 0, 'nope', []]) {
    assert.deepEqual(readInjectedData(value), { closed: [], frequent: [] }, `blob was: ${String(value)}`)
  }
})

test('entries with no usable url are dropped, and a non-string title becomes empty', () => {
  const data = readInjectedData({
    closed: [{ url: 42 }, { title: 'no url' }, null, 'string entry', { url: 'https://ok.example', title: 7 }],
    frequent: [{ url: 'https://f.example', visitCount: 'many' }]
  })
  assert.deepEqual(data.closed, [{ url: 'https://ok.example', title: '' }])
  assert.deepEqual(data.frequent, [{ url: 'https://f.example', title: '', visitCount: 0 }], 'an unusable count reads as zero rather than NaN')
})

test('a count that is not a finite number cannot reach the model as NaN', () => {
  const data = readInjectedData({ frequent: [{ url: 'https://f.example', visitCount: Number.POSITIVE_INFINITY }] })
  assert.equal(data.frequent[0]?.visitCount, 0)
  assert.ok(Number.isFinite(data.frequent[0]?.visitCount))
})
