import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * @kind regression
 * Landed on a clean tree and has never gone red on real code; its reds so far came from planted faults only.
 *
 * Promotion to the detection tag happens only when a real-tree red is recorded here, with the commit.
 * Until then this gate promises "it will not come back", not "it will find the next one".
 */

/**
 * A gate on the shape of surfaced errors.
 *
 * A rejection from the main process reaches the renderer wearing Electron's envelope:
 *
 *   "Error invoking remote method 'aster:tabs:takeOver': Error: The requested tab has closed."
 *
 * That sentence is plumbing, not a message for a person. On 2026-11-16 it was visible in the
 * tab row; it was then fixed in ONE catch, and within minutes the same envelope turned up in
 * seven more places - chat list, chat rename, chat delete, permission card. The count itself
 * was argued about three times (6, 7, 8) because each of us scanned the files we remembered.
 *
 * So this file does not count leaks. It asserts the two properties that make counting
 * unnecessary:
 *
 *   1. every place that surfaces an error to the user goes through `readableError()`;
 *   2. `readableError()` exists once, and its pattern is the precise one.
 *
 * The scan surface is `readdirSync` over the whole renderer - never a list of filenames. A
 * command whose scope comes from memory only finds the leak you already know about, which is
 * exactly how the third file (`permission-card.tsx`) stayed invisible.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const RENDERER = path.join(REPO_ROOT, 'src', 'renderer', 'src');

const rendererFiles = (): string[] => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  return (readdirSync(RENDERER, { recursive: true }) as string[])
    .filter((entry) => /\.(ts|tsx)$/.test(entry))
    .map((entry) => path.join(RENDERER, entry));
};

const sourceOf = (file: string): string => readFileSync(file, 'utf8');

/** Calls that put a failure in front of a person. */
const SURFACING = /\b(setError|setTabAccess)\s*\(/;

const leaksIn = (source: string): string[] =>
  source
    .split('\n')
    .map((line, index) => ({ line, number: index + 1 }))
    // One site in this codebase spans a single line; if that ever stops being true the gate
    // goes quiet rather than wrong, and the count below would drop - so the sentinel test
    // keeps the scan honest.
    .filter(({ line }) => SURFACING.test(line) && /\.message\b/.test(line) && !/readableError\s*\(/.test(line))
    .map(({ line, number }) => `L${number}: ${line.trim()}`);

test('every surfaced error goes through readableError (scan covers the whole renderer)', () => {
  const files = rendererFiles();
  // Sentinel: if the walk broke, this list would be empty and every assertion below would
  // pass while reading nothing.
  assert.ok(files.length >= 8, `expected at least 8 renderer source files, found ${files.length} - the scan is not reading the tree`);

  const offenders: string[] = [];
  let surfacing = 0;
  for (const file of files) {
    const source = sourceOf(file);
    surfacing += source.split('\n').filter((line) => SURFACING.test(line)).length;
    for (const leak of leaksIn(source)) offenders.push(`${path.basename(file)} ${leak}`);
  }
  assert.ok(surfacing >= 6, `expected at least 6 error-surfacing calls, found ${surfacing} - the matcher stopped matching`);
  assert.deepEqual(
    offenders,
    [],
    `these surface a raw rejection message, so the user reads Electron's envelope: ${offenders.join(' | ')}`,
  );
});

test('the matcher control: a bare message is caught, a wrapped one is not', () => {
  // Forward and reverse, both required: without the first, a matcher that matches nothing
  // would look clean; without the second, one that matches everything would look thorough.
  const guilty = "const onFail = (caught) => setError(caught instanceof Error ? caught.message : String(caught))\n";
  const innocent = 'const onFail = (caught) => setError(readableError(caught))\n';
  const cleared = 'const [error, setError] = useState(null)\n';

  assert.equal(leaksIn(guilty).length, 1);
  assert.equal(leaksIn(innocent).length, 0);
  assert.equal(leaksIn(cleared).length, 0);
});

test('readableError is defined once and imported everywhere', () => {
  const definitions = rendererFiles().filter((file) => /export const readableError/.test(sourceOf(file)));
  assert.equal(definitions.length, 1, `readableError must be defined in exactly one module, found ${definitions.length}: ${definitions.map((f) => path.basename(f)).join(', ')}`);

  const users = rendererFiles().filter((file) => /readableError\s*\(/.test(sourceOf(file)));
  assert.ok(users.length >= 3, `expected readableError to be used in at least three modules, found ${users.length}`);
});

test('the envelope pattern stays precise', () => {
  const definition = rendererFiles()
    .map(sourceOf)
    .find((source) => /export const readableError/.test(source)) ?? '';

  // It must match the channel name inside quotes: that is what keeps it from eating real text.
  assert.match(
    definition,
    /\^Error invoking remote method '\[\^'\]\*':/,
    'readableError must anchor on the fixed envelope with a quoted channel name',
  );
  // A greedy pattern would cut a genuine message in half - and the result would still look
  // like a complete error, so nobody would notice the missing words.
  assert.ok(
    !/\^Error\.\*\?:/.test(definition),
    'readableError must not use a greedy "Error ...: " pattern - it would swallow the real message',
  );
  assert.match(definition, /endsWith|trim\(\)/, 'readableError should trim its result rather than pass the envelope through');
});
