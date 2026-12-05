/**
 * @kind regression
 *
 * The attention score is the gate between "kept as trace" and "a model reads it".
 * Every case here is a way the gate could open for the wrong reason: a forgotten
 * tab buying a write-up, an agent's pages counted as the user's reading, or a
 * glance scored like a session.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { attention, WRITE_UP_SCORE } from '../src/main/activity-attention'

test('reading time is seconds of user attention, and only the user counts', () => {
  assert.equal(attention([{ activeMs: 100_000, actor: 'user' }], []), 100)
  assert.equal(attention([{ activeMs: 100_000, actor: 'agent' }], []), 0)
  assert.equal(
    attention(
      [
        { activeMs: 20_000, actor: 'user' },
        { activeMs: 10_000, actor: 'agent' },
        { activeMs: 30_000, actor: 'user' }
      ],
      []
    ),
    50
  )
})

test('one page contributes at most ten minutes, so a tab left open overnight is not a day of reading', () => {
  assert.equal(attention([{ activeMs: 60 * 60_000, actor: 'user' }], []), 600)
})

test('actions add their weight to the time', () => {
  assert.equal(attention([], ['search']), 15)
  assert.equal(attention([], ['select']), 20)
  assert.equal(attention([], ['copy']), 25)
  assert.equal(attention([{ activeMs: 50_000, actor: 'user' }], ['search', 'copy']), 90)
})

test('the threshold is the documented 90 points', () => {
  assert.equal(WRITE_UP_SCORE, 90)
  const justBelow = attention([{ activeMs: 89_000, actor: 'user' }], [])
  const atThreshold = attention([{ activeMs: 89_000, actor: 'user' }], ['search'])
  assert.equal(justBelow, 89)
  assert.equal(atThreshold, 104)
  assert.ok(justBelow < WRITE_UP_SCORE)
  assert.ok(atThreshold >= WRITE_UP_SCORE)
})
