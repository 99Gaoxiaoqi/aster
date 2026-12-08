/**
 * @kind regression
 *
 * The boundary between a page and the recorder: which `postMessage` traffic is ours, and which is
 * somebody else's. The page's `window` is shared with whatever the site runs, so "is this our
 * message" has to be one comparison and it has to be right in both directions - a missing marker
 * means a real step is dropped (a skill that quietly does less than the person did), and a loose one
 * means a site's own widget can write steps into a recorded skill.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { RECORD_MESSAGE_SOURCE, RECORD_STEP_CHANNEL, RECORD_WORLD, pageStepOf } from '../src/shared/record-protocol.js'

test('a step is recognised by the marker and carried through untouched', () => {
  const step = { action: 'fill', target: { tag: 'input', label: 'Email' }, value: 'a@b' }
  assert.deepEqual(pageStepOf({ source: RECORD_MESSAGE_SOURCE, step }), step)
})

test('anything else on the page\'s message traffic is not a step', () => {
  // A page's own widget, with a plausible looking payload and no marker of ours.
  assert.equal(pageStepOf({ source: 'react-devtools-bridge', step: { action: 'click' } }), null)
  assert.equal(pageStepOf({ action: 'click' }), null)
  // Our marker with nothing to carry.
  assert.equal(pageStepOf({ source: RECORD_MESSAGE_SOURCE }), null)
  assert.equal(pageStepOf({ source: RECORD_MESSAGE_SOURCE, step: null }), null)
  assert.equal(pageStepOf({ source: RECORD_MESSAGE_SOURCE, step: 'click' }), null)
  // Shapes `postMessage` also delivers.
  assert.equal(pageStepOf('aster-record'), null)
  assert.equal(pageStepOf(null), null)
  assert.equal(pageStepOf(undefined), null)
  assert.equal(pageStepOf(7), null)
})

test('the marker, the channel and the world are the three names both sides agree on', () => {
  assert.equal(RECORD_MESSAGE_SOURCE, 'aster-record')
  assert.equal(RECORD_STEP_CHANNEL, 'aster:record:step')
  // Its own world, not the selection bar's or the activity recorder's: one world per page script is how
  // one script's globals stay invisible to the next.
  assert.ok(Number.isInteger(RECORD_WORLD))
})
