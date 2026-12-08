/**
 * @kind behavior
 *
 * The tab preview sits against the last tab in the sidebar as often as the first: at the foot of the
 * column, aligning the card's top to the tab's top edge put its bottom below the window, where nobody
 * can read it. Same mistake as the horizontal one it replaced - a position taken from the anchor alone.
 *
 * The card's height is measured at placement time because it changes: the capture arrives after the card
 * is already on screen, and a picture is taller than the placeholder.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { clampPeekTop } from '../src/renderer/src/peek-placement.js'

test('a tab near the top keeps the card at its own edge', () => {
  assert.equal(clampPeekTop(120, 250, 920), 120)
})

test('a tab at the foot lifts the card off the window edge', () => {
  const top = clampPeekTop(880, 250, 920)
  assert.equal(top, 920 - 250 - 8)
  assert.ok(top + 250 <= 920 - 8, 'the card foot has to stay inside the window')
})

test('a card taller than the window still starts at the margin', () => {
  assert.equal(clampPeekTop(400, 1_200, 920), 8)
})

test('the height is the real one: growing the card moves the top up', () => {
  const placeholder = clampPeekTop(700, 161, 920)
  const withPicture = clampPeekTop(700, 260, 920)
  assert.ok(withPicture < placeholder, 'a taller card has to sit higher, or its foot leaves the window')
})
