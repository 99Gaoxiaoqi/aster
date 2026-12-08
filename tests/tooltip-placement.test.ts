import assert from 'node:assert/strict'
import test from 'node:test'

import {
  TOOLTIP_GAP,
  placeTooltip,
  type TooltipPosition,
  type TooltipRect,
  type TooltipSize
} from '../src/renderer/src/tooltip-placement.js'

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
  assert.equal(placed?.side, 'below')
  assert.equal(placed?.top, 20 + 24 + TOOLTIP_GAP)
})

test('no room below at the sidebar foot: the tip goes above, not over the button', () => {
  const placed = placeTooltip(at(100, 170), tip, window)
  assert.equal(placed?.side, 'above')
  assert.equal(placed?.top, 170 - TOOLTIP_GAP - tip.height)
  assert.ok((placed?.top ?? 0) + tip.height <= 170, 'the shadow gap must keep the tip off the control')
})

test('a control at the side with no vertical room uses the space beside it', () => {
  const placed = placeTooltip(at(10, 80), { width: 60, height: 180 }, window)
  assert.equal(placed?.side, 'right')
  assert.equal(placed?.left, 50 + TOOLTIP_GAP)
})

test('the tip stays inside the window at either edge', () => {
  const left = placeTooltip(at(2, 20), tip, window)
  assert.ok((left?.left ?? 0) >= 6)
  const right = placeTooltip(at(270, 20), tip, window)
  assert.ok((right?.left ?? 0) + tip.width <= window.width - 6)
})

test('nowhere fits: the side with more room wins, still clamped inside the window', () => {
  const placed = placeTooltip(at(10, 60), { width: 400, height: 120 }, { width: 200, height: 200 })
  assert.equal(placed?.side, 'below')
  assert.ok((placed?.top ?? 0) >= 6)
})

/**
 * The page's rectangle, as a keep-out.
 *
 * Two separate questions, and they fail independently: a tip can be outside the page and still stick out
 * of the topbar row (a 260px tip over a 54px row), or fit the row and overlap the page (the bug the owner
 * reported on the address bar). Both are asserted below.
 */
const page: TooltipRect = { left: 256, top: 54, right: 1440, bottom: 920 }
const intersects = (p: TooltipPosition, size: TooltipSize, box: TooltipRect): boolean =>
  p.left + size.width > box.left && p.left < box.right && p.top + size.height > box.top && p.top < box.bottom

test('a tip under a topbar control goes into the row instead of onto the page', () => {
  // The reload button, disabled on a skills page: the tip is wider than the sidebar, so "beside" cannot
  // work and "below" would land in the page.
  const reload = at(1100, 16)
  const size = { width: 260, height: 34 }
  const placed = placeTooltip(reload, size, { width: 1440, height: 920 }, page)
  assert.notEqual(placed, null, 'a standard window always has a row position')
  if (placed === null) return
  assert.equal(intersects(placed, size, page), false, 'the tip must not be painted under the page view')
  assert.ok(
    placed.top + size.height <= page.top,
    `the tip has to stay in the topbar row (foot ${placed.top + size.height} vs page top ${page.top})`
  )
})

test('the same tip still keeps clear of the page when its control sits on the page\'s left edge', () => {
  const nearEdge = at(258, 16)
  const size = { width: 200, height: 30 }
  const placed = placeTooltip(nearEdge, size, { width: 1440, height: 920 }, page)
  assert.ok(placed !== null, 'a 200px tip has room in this window')
  if (placed === null) return
  assert.equal(intersects(placed, size, page), false)
})

test('a narrow window with nowhere to put the tip says so, so the caller can use the native one', () => {
  // 260px of tip in a 400px window whose page starts at x=120: no rectangle is both inside the window
  // and outside the page. Returning a clamped position would mean half a sentence on screen or a tip
  // under the page view; `null` is the caller's cue to hand the same text to the browser's tooltip.
  const narrow: TooltipRect = { left: 120, top: 54, right: 400, bottom: 300 }
  const size = { width: 260, height: 34 }
  assert.equal(placeTooltip(at(130, 16), size, { width: 400, height: 300 }, narrow), null)
})

test('the null answer exists only when a page was measured', () => {
  // Without a page rectangle the only constraint is the window, and "the side with more room" is
  // still a usable answer - the old behaviour, kept for surfaces with no page.
  const placed = placeTooltip(at(10, 60), { width: 400, height: 120 }, { width: 200, height: 200 })
  assert.notEqual(placed, null)
})

test('with no page measured, the placement is what it always was', () => {
  const placed = placeTooltip(at(100, 20), tip, window)
  assert.equal(placed?.side, 'below')
})
