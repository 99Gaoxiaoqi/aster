/**
 * @kind regression
 *
 * The four things a zoom feature gets wrong, each pinned before the feature exists.
 *
 * Zoom is a small feature with an unusually high ratio of "looks right once" to "is right": the
 * numbers only show up in a real window on a real page, so the arithmetic is the only part that can be
 * held still here. That is why these tests exist before any Electron call does - the alternative is a
 * feature verified by pressing the key and squinting.
 *
 * Covered below: clamping versus rejecting, the ends of the range, what counts as the same site, and
 * reset. The one thing NOT covered here is "does the page actually get bigger", which needs a window
 * and a real `webContents`; that belongs to whoever can measure pixels, and pretending otherwise is
 * how a test suite ends up proving nothing about the thing the user sees.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, clampZoom, stepZoom, zoomKey } from '../src/main/zoom';

test('out-of-range zoom values clamp to the ends instead of being refused', () => {
  // Not rejected: a stored 0.1 or a hand-edited 10 is a clear intent, and refusing it would snap the
  // tab back to 100% while the settings file still says otherwise - the user sees nothing happen.
  assert.equal(clampZoom(0.1), ZOOM_MIN);
  assert.equal(clampZoom(10), ZOOM_MAX);
  assert.equal(clampZoom(-3), ZOOM_MIN);
  assert.equal(clampZoom(Infinity), ZOOM_MAX);
  assert.equal(clampZoom(-Infinity), ZOOM_MIN);

  // Values inside the range are kept, so this is not a function that always returns a boundary.
  assert.equal(clampZoom(1.5), 1.5);
  assert.equal(clampZoom(ZOOM_MIN), ZOOM_MIN);
  assert.equal(clampZoom(ZOOM_MAX), ZOOM_MAX);
});

test('a missing or broken value becomes 100%, not the smallest zoom', () => {
  // NaN through Math.min/max would come out as NaN and reach setZoomFactor, which is the kind of bug
  // that shows as "the page will not render" rather than "the zoom is wrong".
  assert.equal(clampZoom(NaN), 1);
  assert.equal(clampZoom(null), 1);
  assert.equal(clampZoom(undefined), 1);
});

test('stepping is relative, so the same key moves the same proportion at both ends', () => {
  const fromLow = stepZoom(1, 1) / 1;
  const fromHigh = stepZoom(2, 1) / 2;
  assert.ok(Math.abs(fromLow - fromHigh) < 1e-9, 'one notch in is ' + fromLow + 'x at 100% but ' + fromHigh + 'x at 200%');
  assert.equal(stepZoom(2, 1), 2.2);
  assert.equal(stepZoom(1, -1), 0.909);

  // Both directions return to where they started, which is what makes the control feel reversible.
  assert.equal(stepZoom(stepZoom(1.331, 1), -1), 1.331);
});

test('stepping past the ends stays at the boundary instead of wrapping', () => {
  assert.equal(stepZoom(ZOOM_MAX, 1), ZOOM_MAX);
  assert.equal(stepZoom(ZOOM_MIN, -1), ZOOM_MIN);

  // Repeated presses never escape the range and never return NaN: the arithmetic has to survive being
  // held down, not just pressed once.
  let value = 1;
  for (let press = 0; press < 40; press += 1) value = stepZoom(value, 1);
  assert.equal(value, ZOOM_MAX);
  for (let press = 0; press < 80; press += 1) value = stepZoom(value, -1);
  assert.equal(value, ZOOM_MIN);
});

test('reset lands on exactly 1, not on a product of steps that happens to be near it', () => {
  // 1.1 ** 3 is 1.3310000000000004; a reset implemented as repeated division would drift and the
  // settings file would end up holding that number for "100%".
  const threeNotchesOut = stepZoom(stepZoom(stepZoom(1, 1), 1), 1);
  assert.notEqual(threeNotchesOut, 1);
  assert.equal(threeNotchesOut, 1.331);

  // Three notches in and three back lands on 1 exactly - the rounding is what makes that true, and it
  // is the reason clampZoom rounds at all. (One notch back from 1.331 is 1.21, not 1.1: my own first
  // version of this assertion said 1.1, and the arithmetic said otherwise.)
  assert.equal(stepZoom(1.331, -1), 1.21);
  let value = 1;
  for (let press = 0; press < 3; press += 1) value = stepZoom(value, 1);
  for (let press = 0; press < 3; press += 1) value = stepZoom(value, -1);
  assert.equal(value, 1, 'three notches out and three back returned ' + value + ' instead of 1');

  assert.equal(clampZoom(1), 1);
});

test('a site is scheme + host + port, so two tabs on one site share a zoom level', () => {
  const a = zoomKey('https://example.com/one');
  const b = zoomKey('https://example.com/two?x=1');
  assert.equal(a, b, 'two pages of one site got different keys, so zooming one would not affect the other');
  assert.equal(a, 'https://example.com');

  // The parts that must NOT be merged: a port and a scheme are different origins everywhere else in
  // the browser, and merging them here would be the surprising direction.
  assert.notEqual(zoomKey('https://example.com'), zoomKey('https://example.com:8443'));
  assert.notEqual(zoomKey('https://example.com'), zoomKey('http://example.com'));
  assert.notEqual(zoomKey('https://example.com'), zoomKey('https://sub.example.com'));
});

test('a url with no host is not remembered, rather than sharing one bucket', () => {
  // Internal pages are the case that matters: one shared bucket would mean zooming the history page
  // silently changed the new-tab page as well.
  assert.equal(zoomKey('aster://history'), null);
  assert.equal(zoomKey('aster://newtab/'), null);
  assert.equal(zoomKey('data:text/html,hello'), null);
  assert.equal(zoomKey('about:blank'), null);
  assert.equal(zoomKey('not a url'), null);
  assert.equal(zoomKey(''), null);
});

test('the numbers in this file are the ones the UI will offer', () => {
  // A pointer, not a proof: if these change, someone has to say so here, and the settings surface's
  // own limits (if it grows a zoom row) have to move with them.
  assert.equal(ZOOM_MIN, 0.25);
  assert.equal(ZOOM_MAX, 5);
  assert.ok(ZOOM_STEP > 1, 'a step of ' + ZOOM_STEP + ' would shrink when pressing zoom-in');
});
