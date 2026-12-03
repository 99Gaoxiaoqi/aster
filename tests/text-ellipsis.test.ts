import assert from 'node:assert/strict'
import test from 'node:test'

import { ellipsizeMiddle } from '../src/shared/text-ellipsis.js'

/**
 * @kind behavior
 *
 * A download's name in a toast is server-supplied and can be a hash. The reader still needs to know
 * what kind of file arrived, so the start and the extension survive; the rest goes.
 */

test('a name that fits is untouched', () => {
  assert.equal(ellipsizeMiddle('setup.exe', 20), 'setup.exe')
})

test('a long name keeps its head and its extension', () => {
  const shortened = ellipsizeMiddle('9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08.zip', 24)
  assert.equal(Array.from(shortened).length, 24)
  assert.ok(shortened.startsWith('9f86d0'))
  assert.ok(shortened.endsWith('.zip'))
  assert.ok(shortened.includes('…'))
})

test('a long name without an extension keeps both ends', () => {
  const shortened = ellipsizeMiddle('averylongfilenamewithoutanydotatall'.repeat(2), 20)
  assert.equal(Array.from(shortened).length, 20)
  assert.ok(shortened.startsWith('averylong'))
  assert.ok(shortened.endsWith('tall'))
})

test('characters, not code units: an emoji is not cut in half', () => {
  const shortened = ellipsizeMiddle('😀'.repeat(30) + '.png', 12)
  assert.equal(Array.from(shortened).length, 12)
  assert.ok(shortened.endsWith('.png'))
  assert.ok(!shortened.includes('\uFFFD'))
})

test('a sensibly tiny budget still says something', () => {
  assert.equal(ellipsizeMiddle('abcdef', 1), '…')
  assert.ok(ellipsizeMiddle('abcdef', 2).startsWith('a'))
})
