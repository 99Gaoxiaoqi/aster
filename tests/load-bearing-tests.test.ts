/**
 * @kind detection
 *
 * The load-bearing tests, by name.
 *
 * This exists because three of them were lost today without a trace. A file was rewritten from an
 * earlier snapshot, three contract checks vanished, and the suite's total went straight back to where it
 * had been - because the file that replaced it also had fourteen tests. Nothing failed. `git log` showed
 * one ordinary commit. The only way to notice was to remember what had been there.
 *
 * Totals cannot catch that, so this does not count. It names. Each entry below is a test that caught a
 * real defect on this tree today, and the list is checked in one direction only - presence. A test that
 * grows old and is deliberately deleted has to be deleted here too, which is the point: removing one of
 * these becomes a two-file change somebody can see in review.
 *
 * What this cannot do: tell a real assertion from a stub with the same name. A rename is caught; an
 * emptied body is not. That is a job for review, and pretending otherwise would be the "reads nothing,
 * passes" failure this file is meant to prevent.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

/** Every name here has a defect behind it, found on this tree. */
const LOAD_BEARING = [
  // the bookmarks page: the three halves of one wiring mistake
  'the page and the route agree on the query parameters they use',
  'the page is given styles to render with',
  'the style the route passes defines the variables the page uses',
  // the new-tab url: equality never matched, and two copies drifted apart within minutes
  'no equality comparison with the new-tab url survives outside the recorded ones',
  'both copies of the pattern answer the same way, or two surfaces disagree about the same url',
  'the pattern extractor reads a fixed sample the way an eye does',
  // actions: a registry entry that nothing handles, and a reason citing a channel that never existed
  'every renderer-only action has a branch that handles it',
  'a renderer-only reason does not cite a channel that does not exist',
  // layering: a modal that opened behind the native view
  'every modal-open flag in the store hides the page while it is open',
  // ipc: half-wired channels, and a channel registered twice
  'every channel the preload calls has a handler',
  'no channel is registered twice',
  // modules written and never called
  'every module is imported by something, or says why it is not',
  // palettes that drift from the stylesheet
  'every inline colour declaration is still a copy of the palette',
  'a palette copied into any source file is compared against the stylesheet',
  // contrast regressions that already had to be fixed once
  'a dangerous permission badge stays readable on the pale pink fill',
  // a theme control offering a value no rule can paint
  'nobody can pick a theme value that no rule paints',
  // a stylesheet that sat entirely outside the token scan, and the guard that keeps the scan from
  // biting ordinary template literals - the second one is a false-positive guard, the kind most likely
  // to be deleted as "redundant" and the most expensive to lose
  'the real bookmarks stylesheet is on the scan surface and is clean today',
  'a template literal that is not CSS is left alone',
];

const testFiles = (): string[] =>
  readdirSync(path.join(REPO_ROOT, 'tests'))
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => 'tests/' + name);

/** Names as written in the sources. A test's title is what survives a move between files. */
const declaredNames = (): Map<string, string[]> => {
  const found = new Map<string, string[]>();
  for (const rel of testFiles()) {
    const source = readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    for (const match of source.matchAll(/test\(\s*'([^']+)'/g)) {
      const owners = found.get(match[1]) ?? [];
      owners.push(rel);
      found.set(match[1], owners);
    }
    for (const match of source.matchAll(/test\(\s*"([^"]+)"/g)) {
      const owners = found.get(match[1]) ?? [];
      owners.push(rel);
      found.set(match[1], owners);
    }
  }
  return found;
};

test('every load-bearing check is still in the suite, by name', () => {
  const declared = declaredNames();

  // Guard: a scan that read nothing would report every name missing, but a scan that read one file
  // would report some. Both are loud, and that is the point - this must not pass by reading nothing.
  assert.ok(declared.size >= 100, 'the scan found ' + declared.size + ' test names; the suite has more than that, so the scan is broken');

  const missing = LOAD_BEARING.filter((name) => !declared.has(name));
  assert.deepEqual(
    missing,
    [],
    'these checks are load-bearing (each one caught a real defect) and are no longer in the suite:\n  ' +
      missing.join('\n  '),
  );

  // A name that appears twice is not two checks; it is one check and a copy somebody pasted.
  const duplicated = LOAD_BEARING.filter((name) => (declared.get(name) ?? []).length > 1).map(
    (name) => name + ' -> ' + (declared.get(name) ?? []).join(', '),
  );
  assert.deepEqual(duplicated, [], 'these names appear more than once, so one of them is not being read as intended:\n  ' + duplicated.join('\n  '));
});
