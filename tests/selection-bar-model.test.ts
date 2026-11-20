/**
 * @kind regression
 *
 * The selection bar's two promises that can be checked without a page: it does not appear for a selection nobody
 * meant, and it never lands on top of the text it is annotating.
 *
 * The overlap test is written against `placeSelectionBar`'s output converted back to a rectangle, so it fails if the
 * placement math ever drifts - rather than restating the math in the test and agreeing with itself.
 *
 * Not covered: where the selection comes from (main injects a probe into the page) and the four actions.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BAR_GAP,
  VIEWPORT_MARGIN,
  overlaps,
  placeSelectionBar,
  shouldShowSelectionBar,
  type SelectionRect
} from '../src/renderer/src/selection-bar-model';

const bar = { width: 240, height: 32 };
const viewport = { width: 1000, height: 800 };

const rect = (over: Partial<SelectionRect> = {}): SelectionRect => ({ x: 400, y: 300, width: 200, height: 20, ...over });

test('one character or whitespace is not a selection worth a bar', () => {
  assert.equal(shouldShowSelectionBar('a', rect()), false);
  assert.equal(shouldShowSelectionBar('  ', rect()), false);
  assert.equal(shouldShowSelectionBar('', rect()), false);
  // The positive control: two real characters is a selection.
  assert.equal(shouldShowSelectionBar('你好', rect()), true);
});

test('a collapsed rect gets no bar, because that is a caret rather than a selection', () => {
  assert.equal(shouldShowSelectionBar('selected text', rect({ width: 0 })), false);
  assert.equal(shouldShowSelectionBar('selected text', rect({ height: 0 })), false);
});

test('the bar prefers the space above the selection', () => {
  const placed = placeSelectionBar(rect(), viewport, bar);
  assert.equal(placed.side, 'above');
  assert.ok(placed.top + bar.height <= 300 - BAR_GAP);
});

test('at the top of the page it moves below, instead of being pushed off screen', () => {
  const placed = placeSelectionBar(rect({ y: 2 }), viewport, bar);
  assert.equal(placed.side, 'below');
  assert.ok(placed.top >= 2 + 20 + BAR_GAP);
});

test('the bar never covers the selection it belongs to', () => {
  const cases: SelectionRect[] = [
    rect(),
    rect({ y: 2 }),
    rect({ y: 790 }),
    rect({ x: 0 }),
    rect({ x: 950, width: 50 }),
    rect({ x: 480, y: 400, width: 40, height: 40 })
  ];
  for (const selection of cases) {
    const placed = placeSelectionBar(selection, viewport, bar)
    const asRect = { x: placed.left, y: placed.top, width: bar.width, height: bar.height }
    assert.equal(overlaps(selection, asRect), false, `overlap for ${JSON.stringify(selection)} -> ${JSON.stringify(placed)}`)
  }
});

test('the bar stays inside the window at both edges', () => {
  const left = placeSelectionBar(rect({ x: 0, width: 10 }), viewport, bar)
  assert.ok(left.left >= VIEWPORT_MARGIN)
  const right = placeSelectionBar(rect({ x: 990, width: 10 }), viewport, bar)
  assert.ok(right.left + bar.width <= viewport.width - VIEWPORT_MARGIN + 0.001)
});
