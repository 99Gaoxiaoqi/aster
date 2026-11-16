/**
 * @kind detection
 *
 * Split view is arithmetic, and the arithmetic has one property that matters: the two panes and the
 * gap fit exactly inside the area they were given. Everything else here is the awkward case that
 * property has to survive - odd pixels, a gap wider than the area, a window dragged almost shut.
 *
 * What this cannot see: whether the two views are actually drawn. That needs a window, and the
 * handoff says so.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { MIN_PANE_WIDTH, SPLIT_GAP, splitRects } from '../src/main/split-layout.js'

const area = (width: number, height = 800, x = 0, y = 0) => ({ x, y, width, height })

test('two panes and the gap fit exactly inside the area, at every width', () => {
  // The property, swept: a layout that overflows by the gap clips the right pane against the window
  // frame, and that reads as a resize bug rather than a layout bug.
  for (let width = 500; width <= 1400; width++) {
    const layout = splitRects(area(width))
    assert.ok(layout !== null, `refused at ${width}px`)
    const span = layout.left.width + SPLIT_GAP + layout.right.width
    assert.equal(span, width, `width ${width}: panes span ${span}`)
    assert.equal(layout.right.x, layout.left.x + layout.left.width + SPLIT_GAP, `width ${width}: right pane starts in the wrong place`)
  }
})

test('an odd pixel goes to the left pane, and always to the same side', () => {
  const odd = splitRects(area(1001))
  assert.ok(odd !== null)
  assert.equal(odd.left.width, odd.right.width + 1)
})

test('an area too small to hold two panes is refused rather than drawn as slivers', () => {
  // The floor is two panes *plus the gap*: the gap is part of what has to fit, so the smallest
  // usable area is `2 * MIN_PANE_WIDTH + SPLIT_GAP`, not `2 * MIN_PANE_WIDTH`.
  const floor = MIN_PANE_WIDTH * 2 + SPLIT_GAP
  assert.equal(splitRects(area(floor - 1)), null)
  assert.equal(splitRects(area(200)), null)
  assert.equal(splitRects(area(0)), null)
  assert.ok(splitRects(area(floor)) !== null, 'exactly at the floor it should work')
  const smallest = splitRects(area(floor))
  assert.ok(smallest !== null)
  assert.equal(smallest.left.width, MIN_PANE_WIDTH)
  assert.equal(smallest.right.width, MIN_PANE_WIDTH)
})

test('a negative or absurd gap cannot produce a negative pane', () => {
  const huge = splitRects(area(900), 2000)
  assert.equal(huge, null, 'a gap wider than the area leaves no room for panes')
  const negative = splitRects(area(900), -20)
  assert.ok(negative !== null)
  assert.ok(negative.left.width > 0 && negative.right.width > 0)
})

test('the layout follows the content area rather than assuming the window origin', () => {
  const moved = splitRects(area(900, 600, 248, 46))
  assert.ok(moved !== null)
  assert.equal(moved.left.x, 248)
  assert.equal(moved.left.y, 46)
  assert.equal(moved.left.height, 600)
  assert.equal(moved.right.y, 46)
})

test('fractional bounds are rounded, so a pane never starts half a pixel off', () => {
  const layout = splitRects({ x: 10.4, y: 20.6, width: 900.5, height: 600.2 })
  assert.ok(layout !== null)
  for (const value of [layout.left.x, layout.left.y, layout.left.width, layout.left.height, layout.right.x]) {
    assert.equal(Number.isInteger(value), true, `not an integer: ${value}`)
  }
})
