/**
 * @kind detection
 *
 * A screenshot the model never sees, and a stop that does not stop.
 *
 * Both are the same shape as tonight's other severe defects - **failure without a sound** - so both tests
 * check the sentence as well as the decision. A verdict that says "user-only" without telling the model is
 * not good enough: the model will describe a layout it did not look at, in fluent prose.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ACCEPTED_IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  decideScreenshot,
  shouldSendImage,
  type CaptureMeta,
} from '../src/agent/screenshot-policy';
import { STOP_BUDGET_MS, describeStop, stopWithin, type PendingWork } from '../src/agent/stop-timeout';

const capture = (over: Partial<CaptureMeta> = {}): CaptureMeta => ({
  mimeType: 'image/png',
  byteLength: 240_000,
  width: 1280,
  height: 800,
  ...over,
});

/* ---------------------------------------------------------------- screenshot policy */

test('an ordinary capture goes to the model, and the notice says it did', () => {
  const verdict = decideScreenshot(capture());
  assert.equal(verdict.kind, 'model');
  assert.equal(verdict.code, 'ok');
  assert.match(verdict.notice, /1280×800/, 'the notice names the dimensions the model is looking at');
  assert.equal(shouldSendImage(verdict), true);
});

test('an oversized capture is withheld from the model, and the notice says so in words it can act on', () => {
  const verdict = decideScreenshot(capture({ byteLength: MAX_IMAGE_BYTES + 1 }));
  assert.equal(verdict.kind, 'user-only');
  assert.equal(verdict.code, 'too-large');
  assert.equal(shouldSendImage(verdict), false);
  // The defect this file exists for: a model that is not told will describe what it cannot see.
  assert.match(verdict.notice, /NOT to you/, 'the notice must say the model did not get the picture');
  assert.match(verdict.notice, /read the page text/, 'and must say what to do instead');
});

test('an image type the API will not accept is refused before size is even considered', () => {
  const verdict = decideScreenshot(capture({ mimeType: 'image/bmp', byteLength: 10 }));
  assert.equal(verdict.code, 'unsupported-type', 'a small file of the wrong type must not be reported as acceptable');
  assert.match(verdict.notice, /no retry with a different size would help/);
});

test('a capture with an absurd pixel count is withheld, even when it compresses small', () => {
  const verdict = decideScreenshot(capture({ width: MAX_IMAGE_EDGE + 1, height: MAX_IMAGE_EDGE + 1, byteLength: 1024 }));
  assert.equal(verdict.code, 'too-many-pixels', 'a 1024-byte image can still be 4097×4097 pixels of flat colour');
  assert.equal(shouldSendImage(verdict), false);
});

test('every accepted type is actually accepted, so the list is not a decoration', () => {
  for (const mimeType of ACCEPTED_IMAGE_TYPES) {
    assert.equal(decideScreenshot(capture({ mimeType })).kind, 'model', mimeType + ' is in the list but rejected');
  }
  assert.equal(decideScreenshot(capture({ mimeType: 'image/gif' })).kind, 'user-only', 'gif is not in the list');
});

/* ---------------------------------------------------------------- stop timeout */

const never = (): Promise<void> => new Promise<void>(() => {});
const soon = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('a stop with nothing running says so, rather than claiming it stopped something', () => {
  const outcome = { status: 'nothing-to-stop' as const, waitedMs: 0 };
  assert.equal(describeStop(outcome), 'Nothing was running.');
});

test('a stop waits for work that finishes inside the budget, and reports stopped', async () => {
  const work: PendingWork[] = [{ name: 'screenshot_tab', work: soon(20) }];
  const outcome = await stopWithin(work, 200);
  assert.equal(outcome.status, 'stopped');
  assert.ok(outcome.waitedMs < 200, 'it must not burn the whole budget when the work finished early');
});

test('a stop that cannot end the work gives up and names what is still running', async () => {
  const work: PendingWork[] = [
    { name: 'screenshot_tab', work: never() },
    { name: 'mcp:playwright/navigate', work: never() },
    { name: 'read_tab', work: soon(5) },
  ];
  const outcome = await stopWithin(work, 60);

  assert.equal(outcome.status, 'gave-up');
  assert.deepEqual(outcome.pending, ['screenshot_tab', 'mcp:playwright/navigate'], 'the finished call is not in the list');

  const sentence = describeStop(outcome);
  assert.match(sentence, /still running/, 'the sentence must not read as a clean stop');
  assert.match(sentence, /screenshot_tab/, 'and must name at least one thing a person can look for');
});

test('the budget is one deadline for the whole stop, not one per item', async () => {
  const work: PendingWork[] = [
    { name: 'a', work: never() },
    { name: 'b', work: never() },
    { name: 'c', work: never() },
  ];
  const startedAt = Date.now();
  const outcome = await stopWithin(work, 50);
  const elapsed = Date.now() - startedAt;

  assert.equal(outcome.status, 'gave-up');
  assert.ok(elapsed < 500, 'three stuck calls must not add up to three budgets, the stop took ' + elapsed + ' ms');
});

test('a failed tool does not make the stop look unfinished', async () => {
  const work: PendingWork[] = [
    {
      name: 'fetch_page',
      work: Promise.reject(new Error('network down')),
    },
  ];
  const outcome = await stopWithin(work, 100);
  // The question is "is it still running", not "did it succeed". A rejected call is finished.
  assert.equal(outcome.status, 'stopped');
});

test('the default budget is short enough for a UI to show it', () => {
  assert.ok(STOP_BUDGET_MS > 0 && STOP_BUDGET_MS <= 5000, 'a stop budget of ' + STOP_BUDGET_MS + ' ms is not a budget');
});
