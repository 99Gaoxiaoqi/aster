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
import { readFileSync } from 'node:fs'
import path from 'node:path'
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

/**
 * Where the height the clamp uses comes from, checked as source because it is a decision about which
 * number to measure.
 *
 * The entrance animation scales the card (`motion-pop`), so `getBoundingClientRect().height` reports the
 * projected size - smaller while it plays, and `ResizeObserver` does not fire when only a transform
 * changes. Clamping with it left a margin chosen by the animation's phase: 3px of window gap on one
 * hover and 8px on the next, from identical code.
 */
const SOURCE = readFileSync(path.join(process.env.ASTER_REPO_ROOT ?? '', 'src/renderer/src/peek.tsx'), 'utf8')

test('the clamp measures layout height, not the transform-projected one', () => {
  assert.match(SOURCE, /clampPeekTop\(shown\.rect\.top, cardHeight/, 'the clamp call moved; update this check')
  assert.match(SOURCE, /element\.offsetHeight/, 'the height has to come from layout, which a transform does not change')
  assert.doesNotMatch(
    SOURCE,
    /getBoundingClientRect\(\)\.height/,
    'a projected height is only correct at the end of the entrance animation, and this clamp runs during it'
  )
})
