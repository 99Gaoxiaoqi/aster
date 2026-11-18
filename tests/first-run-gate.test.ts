/**
 * @kind regression
 *
 * The wizard's one decision, tested apart from React: a fresh profile sees it, an answered or unknown profile
 * does not. The unknown case matters most - the main process answers null before its store exists, and treating
 * that as "show" would ask the same question on every launch, because the answer could not be recorded either.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { shouldShowFirstRun } from '../src/renderer/src/first-run-gate';

test('a fresh profile sees the wizard, an answered one does not', () => {
  // The settings store writes false only for a profile that has never answered.
  assert.equal(shouldShowFirstRun(false), true);
  assert.equal(shouldShowFirstRun(true), false);
});

test('an upgrade is not a first run', () => {
  // The store records true for settings files that predate the field, so a profile in use for months does not
  // get a welcome screen it never asked for.
  assert.equal(shouldShowFirstRun(true), false);
});

test('not knowing is not permission to ask', () => {
  assert.equal(shouldShowFirstRun(null), false);
});
