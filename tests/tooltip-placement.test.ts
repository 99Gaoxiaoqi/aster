import assert from 'node:assert/strict'
import test from 'node:test'

import { TOOLTIP_GAP, placeTooltip } from '../src/renderer/src/tooltip-placement.js'

/**
 * @kind behavior
 *
 * A tooltip that covers its own control takes the pointer and the next click, so a button at the
 * sidebar's foot appeared to need pressing twice. The four placements are checked from the side they
 * land on, because that is the observable difference; the pixel arithmetic only matters inside the
 * window.
 */

const window = { width: 300, height: 200 }
const tip = { width: 120, height: 30 }
const at = (left: number, top: number, width = 40, height = 24) => ({
  left,
  top,
  right: left + width,
  bottom: top + height
})

test('room below: the tip sits under the control, clear of its shadow', () => {
  const placed = placeTooltip(at(100, 20), tip, window)
  assert.equal(placed.side, 'below')
  assert.equal(placed.top, 20 + 24 + TOOLTIP_GAP)
})

test('no room below at the sidebar foot: the tip goes above, not over the button', () => {
  const placed = placeTooltip(at(100, 170), tip, window)
  assert.equal(placed.side, 'above')
  assert.equal(placed.top, 170 - TOOLTIP_GAP - tip.height)
  assert.ok(placed.top + tip.height <= 170, 'the shadow gap must keep the tip off the control')
})

test('a control at the side with no vertical room uses the space beside it', () => {
  const placed = placeTooltip(at(10, 80), { width: 60, height: 180 }, window)
  assert.equal(placed.side, 'right')
  assert.equal(placed.left, 50 + TOOLTIP_GAP)
})

test('the tip stays inside the window at either edge', () => {
  const left = placeTooltip(at(2, 20), tip, window)
  assert.ok(left.left >= 6)
  const right = placeTooltip(at(270, 20), tip, window)
  assert.ok(right.left + tip.width <= window.width - 6)
})

test('nowhere fits: the side with more room wins, still clamped inside the window', () => {
  const placed = placeTooltip(at(10, 60), { width: 400, height: 120 }, { width: 200, height: 200 })
  assert.equal(placed.side, 'below')
  assert.ok(placed.top >= 6)
})
