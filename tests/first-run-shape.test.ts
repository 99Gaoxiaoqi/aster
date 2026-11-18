/**
 * @kind regression
 *
 * A shape gate for the first-run wizard's bridge calls.
 *
 * This exists because of a real defect: the component declared its own `FirstRunApi` and put it on
 * `window.aster` with `as unknown as`, which hid the fact that the bridge exposes `firstRun.done()` and no
 * `get()`. Typecheck passed, the full suite passed, and the wizard could never appear - a `TypeError` was
 * thrown into an empty `catch`. A cast that suppresses the real type is a green light for exactly this.
 *
 * So the source is checked for the two things that made it invisible: the cast, and a locally-declared
 * bridge interface. The positive controls below fail if the file stops using the real API at all (a
 * rewrite that drops the calls would otherwise pass by saying nothing).
 *
 * Not covered: that the main process handler writes `firstRunDone` - that is a settings-store test, and it
 * lives with the store.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const source = readFileSync(join(process.cwd(), 'src', 'renderer', 'src', 'first-run.tsx'), 'utf8');

test('the wizard calls the bridge through its declared type, with no cast that hides it', () => {
  assert.doesNotMatch(source, /as unknown as/, 'a cast here hides a renamed bridge member from typecheck');
});

test('the wizard does not declare its own version of the bridge', () => {
  // A local interface with `get`/`markDone` was the shape that did not exist.
  assert.doesNotMatch(source, /interface\s+FirstRunApi/);
  assert.doesNotMatch(source, /markDone/);
});

test('the wizard reads and writes the flag through the calls the bridge actually has', () => {
  // Positive controls: if these vanish, the two negative assertions above pass vacuously.
  assert.match(source, /window\.aster\.settings\.get\(\)/);
  assert.match(source, /window\.aster\.firstRun\.done\(\)/);
});

test('the optional import API is shape-checked, not assumed', () => {
  // `import` is guarded because it may not be exposed yet; when it is, a differently named member must fall
  // back to "not ready" instead of throwing inside a catch.
  assert.match(source, /typeof candidate\.scan !== 'function'/);
  assert.match(source, /typeof candidate\.apply !== 'function'/);
});
