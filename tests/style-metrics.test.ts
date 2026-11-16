import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
 * A gate on the ruler.
 *
 * `scripts/style-metrics.mjs` is the one measurement everybody quotes when they say "spacing
 * kinds went from X to Y". On 2026-11-16 it broke twice and both times somebody else noticed
 * first: once it died half way through printing, once `--json` printed a valid object followed
 * by a human sentence on the same stream - readable, unparseable, and invisible in a terminal.
 *
 * That is the shape to guard against: a shared instrument that quietly changes what it reports,
 * while every reader keeps quoting the old meaning. So the ruler gets a check of its own.
 *
 * Both failure modes are covered by construction:
 *   - the process must exit 0 (a crash inside execFileSync throws, so this test goes red);
 *   - stdout must parse as JSON with nothing trailing (the second break of the day);
 *   - and the numbers must be non-zero, because "read nothing and reported 0" is the third way
 *     an instrument lies, and it is the one that looks most like a result.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'style-metrics.mjs');

const run = (args: string[]): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  return execFileSync(process.execPath, [SCRIPT, ...args], { cwd: REPO_ROOT, encoding: 'utf8' });
};

test('style-metrics --json emits parseable JSON on stdout, and nothing after it', () => {
  const stdout = run(['--json']);
  const parsed = JSON.parse(stdout) as {
    spacingKinds?: unknown;
    spacingKindsByProperty?: Record<string, unknown>;
    selfCheck?: { ok?: unknown };
  };

  assert.equal(typeof parsed.spacingKinds, 'number');
  assert.ok((parsed.spacingKinds as number) > 0, '"read 0 kinds" must be red, not a pass');

  const groups = parsed.spacingKindsByProperty ?? {};
  assert.deepEqual(Object.keys(groups).sort(), ['gap', 'margin', 'padding']);
  for (const [name, kinds] of Object.entries(groups)) {
    assert.equal(typeof kinds, 'number', `spacingKindsByProperty.${name} should be a number`);
    assert.ok((kinds as number) > 0, `spacingKindsByProperty.${name} is ${kinds} - the report found nothing`);
  }

  // The verdict travels inside the object, so the two cannot drift apart.
  assert.equal(parsed.selfCheck?.ok, true, 'the tool flagged its own numbers as unusable');
});

test('style-metrics in human mode exits 0 and prints the per-property counts', () => {
  const stdout = run([]);
  assert.match(stdout, /spacing kinds\s+\d+ \(union\)/);
  assert.match(stdout, /per property: gap \d+ · padding \d+ · margin \d+/);
  assert.doesNotMatch(stdout, /\(not computed\)/, 'a field went missing and the report said so - fix the tool before quoting it');
  assert.match(stdout, /self-check\s+ok/);
});
