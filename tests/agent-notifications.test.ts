/**
 * @kind regression
 *
 * The two notification gates. Both failures are silent: a note while the person is looking at the
 * card, or a "done" note after a five-second lookup, trains them to ignore the next real one.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FINISHED_NOTIFY_MIN_MS,
  finishedWanted,
  firstSentence,
  needsYouWanted
} from '../src/shared/agent-attention'

test('a needs-you note needs support, the switch, and a window that is not in front', () => {
  assert.equal(needsYouWanted({ supported: true, enabled: true, focused: false }), true)
  assert.equal(needsYouWanted({ supported: false, enabled: true, focused: false }), false)
  assert.equal(needsYouWanted({ supported: true, enabled: false, focused: false }), false)
  assert.equal(needsYouWanted({ supported: true, enabled: true, focused: true }), false, 'the card is already on screen')
})

test('a finished run notifies only after the threshold and only from the background', () => {
  const base = { supported: true, enabled: true, focused: false }
  assert.equal(finishedWanted({ ...base, ms: FINISHED_NOTIFY_MIN_MS - 1 }), false)
  assert.equal(finishedWanted({ ...base, ms: FINISHED_NOTIFY_MIN_MS }), true)
  assert.equal(finishedWanted({ ...base, ms: FINISHED_NOTIFY_MIN_MS * 3, focused: true }), false)
  assert.equal(finishedWanted({ ...base, ms: FINISHED_NOTIFY_MIN_MS * 3, enabled: false }), false)
})

test('the body is one plain sentence, with markup and list punctuation gone', () => {
  assert.equal(firstSentence('## Done\n\nI found **three** prices.'), 'Done')
  assert.equal(firstSentence('- The answer is 42. Then more.'), 'The answer is 42.')
  assert.equal(firstSentence('中文回答。后面还有。'), '中文回答。')
  assert.equal(firstSentence('x'.repeat(400)).length, 180)
  assert.equal(firstSentence(''), '')
})
