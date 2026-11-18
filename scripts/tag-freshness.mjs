#!/usr/bin/env node
/**
 * tag-freshness.mjs - are the bytes we tested the bytes we tagged?
 *
 * Twice tonight a release went out from a tree that was not the tree somebody had run: once because a
 * newly added test carried a wrong assertion and was committed before it was ever executed, and once
 * because a "fix" was described as done while the file stood unchanged. Both have the same shape - **the
 * claim happened before the check** - and neither can be caught by the test suite, because the suite only
 * ever sees the working tree.
 *
 * This script compares three things that people assume are the same:
 *
 *   HEAD                     the commit
 *   the tag on it            what a checkout reproduces
 *   the working tree         what was actually tested
 *
 * Usage:  node scripts/tag-freshness.mjs            # use the tag on HEAD
 *         node scripts/tag-freshness.mjs v0.27.0   # check a specific tag
 *         node scripts/tag-freshness.mjs --green   # also run the suite, and fail if it is red
 *
 * What it proves: the tracked files in the working tree are byte-identical to the tag's.
 * What it does NOT prove: that those files pass. A tag whose tests are wrong is perfectly fresh - that is
 * exactly what went wrong tonight, and no amount of diffing would have caught it. The two questions are
 * different, and this script answers only the first UNLESS `--green` is passed.
 *
 * Why `--green` is opt-in rather than always on: a byte comparison is instant and a suite is minutes, and a
 * check that runs everything answers neither question sharply. But when it IS passed, both questions are
 * about the same tree by construction - and that is the only way the pair means anything. A green run on a
 * dirty tree says nothing about the tag, which is why the byte check failing already fails this script.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs, { readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const run = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

let failed = false;
const report = (ok, message, detail = '') => {
  if (!ok) failed = true;
  console.log((ok ? 'ok    ' : 'FAIL  ') + message + (detail === '' ? '' : '  [' + detail + ']'));
};

const head = run(['rev-parse', '--short', 'HEAD']);
// Flags are filtered out before the positional tag is read: `tag-freshness.mjs --green` must not be read as
// "check the tag named --green".
const argv = process.argv.slice(2);
const green = argv.includes('--green');
const requested = argv.filter((arg) => !arg.startsWith('--'))[0];
const tagsHere = run(['tag', '--points-at', 'HEAD']).split(/\r?\n/).filter(Boolean);

const tag = requested ?? tagsHere[0] ?? null;
report(tag !== null, 'a tag was found to check against', tag ?? 'none points at HEAD (' + head + ')');

if (tag !== null) {
  // 1. Is there anything uncommitted? A dirty tree means "the thing I ran" is not "the thing that shipped".
  //
  // Modified tracked files and untracked files are reported separately, because they are different risks
  // and merging them produces the worst outcome of both: the checker's own untracked file makes every run
  // red for a reason that has nothing to do with the tree, which is how a check stops being read. A
  // modified tracked file is the dangerous one - the 0.27.1 and 0.27.2 tags both shipped a red test for
  // exactly this reason: the fix existed in the working tree and nobody committed it.
  // The suite compiles what it needs; the app's two tsconfigs are a separate check. v0.37.2 shipped with a
  // typecheck error under a green suite for exactly that reason, so both are read here.
  const tsc = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.node.json', '--noEmit'], {
    encoding: 'utf8'
  });
  const tscWeb = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.web.json', '--noEmit'], {
    encoding: 'utf8'
  });
  // The tests have their own project, and it was covered by nobody: a type error under tests/ made the suite
  // exit 2, and the report said "suite FAIL" - so the reader concluded the tests were failing when in fact not
  // one of them ran, which makes every runtime number in that run meaningless. The signal already existed
  // (run-tests.mjs distinguishes exit 2); it just was not named. This line names it, at about +1.3s.
  const tscTests = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.test.json', '--noEmit'], {
    encoding: 'utf8'
  });
  report(
    tsc.status === 0 && tscWeb.status === 0,
    'tsc typechecks the WORKING TREE',
    'node exit=' + tsc.status + ' web exit=' + tscWeb.status
  );
  report(tscTests.status === 0, 'tsc typechecks the TESTS', 'test exit=' + tscTests.status)

  // The scripts themselves are the carrier of every other reading here, and no tsconfig covers them: somebody
  // editing this file is not told it stopped parsing, they just see the next command fail for no stated reason.
  // `node --check` is the cheapest way to say that out loud.
  const scriptFiles = readdirSync(path.join(ROOT, 'scripts')).filter((name) => name.endsWith('.mjs'));
  const brokenScripts = scriptFiles.filter((name) => {
    const checked = spawnSync(process.execPath, ['--check', path.join('scripts', name)], { encoding: 'utf8' });
    return checked.status !== 0;
  });
  report(
    brokenScripts.length === 0,
    'every script parses',
    scriptFiles.length + ' file(s)' + (brokenScripts.length === 0 ? '' : ', broken: ' + brokenScripts.join(', '))
  );

  const status = run(['status', '--porcelain']).split(/\r?\n/).filter((line) => line.trim() !== '');
  const modified = status.filter((line) => !line.startsWith('??'));
  const untracked = status.filter((line) => line.startsWith('??'));
  report(
    modified.length === 0,
    'no tracked file has uncommitted changes',
    modified.length === 0 ? '' : modified.length + ' file(s), first: ' + modified[0],
  );
  if (untracked.length > 0) {
    console.log(
      'note  ' +
        untracked.length +
        ' untracked path(s) will not be in any tag until added: ' +
        untracked.slice(0, 5).join(', ') +
        (untracked.length > 5 ? ', …' : ''),
    );
  }

  // 2. Does the tag point at HEAD, or somewhere else? A tag on an older commit is not wrong, but it means
  //    the checks above and below describe different trees unless someone says so out loud.
  report(tagsHere.includes(tag), 'the tag points at HEAD', tag + ' → ' + head);

  // 3. The real question: same bytes - but "same bytes" needs a qualification that no plain diff makes.
  //
  // A UTF-8 BOM or a line-ending flip makes git report a modified file forever while changing nothing a
  // compiler or a reader would notice. Failing on that is how a useful check gets switched off (tonight's
  // lesson, twice over), so the difference is classified: content that survives normalisation is reported
  // as a note, and only real changes fail.
  const changed = run(['diff', '--name-only', tag, '--']).split(/\r?\n/).filter(Boolean);
  if (changed.length === 0) {
    report(true, 'tracked files are byte-identical to the tag', tag);
  } else {
    const normalise = (text) => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const real = [];
    const cosmetic = [];
    for (const file of changed) {
      let work = '';
      try {
        work = fs.readFileSync(file, 'utf8');
      } catch {
        real.push(file + ' (missing from the working tree)');
        continue;
      }
      const tagged = execFileSync('git', ['show', tag + ':' + file], { encoding: 'utf8' });
      if (normalise(work) === normalise(tagged)) cosmetic.push(file);
      else real.push(file);
    }
    if (cosmetic.length > 0) {
      console.log('note  these differ only by BOM or line endings: ' + cosmetic.join(', '));
    }
    report(
      real.length === 0,
      'tracked files match the tag once BOM and line endings are ignored',
      real.length === 0 ? tag : real.length + ' real change(s): ' + real.slice(0, 5).join(', '),
    );
  }
}

/**
 * The last line is the one people quote in a report, so it has to say WHICH TREE the numbers belong to.
 *
 * "640 pass" is not a fact about the release; it is a fact about the working tree at the moment it ran. Twice
 * tonight those were different trees, and both times the sentence in the channel was true and the tagged
 * artefact was red. A status line that does not name its tree is the sentence that does the damage.
 */
if (green) {
  // The suite is run through its own entry point, not through `npm test`: npm adds a shell layer whose exit
  // code is the shell's, which is the same "which number did I actually read" problem one level down.
  // The suite compiles what it needs; the app's two tsconfigs are a separate check. v0.37.2 shipped with a
  // typecheck error under a green suite for exactly that reason, so both are run here: a reading that can be
  // half-reported is worse than no reading.
  const tsc = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '-p', 'tsconfig.node.json', '--noEmit'],
    { encoding: 'utf8' }
  );
  const tscWeb = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '-p', 'tsconfig.web.json', '--noEmit'],
    { encoding: 'utf8' }
  );
  const suite = spawnSync(process.execPath, ['scripts/run-tests.mjs'], { encoding: 'utf8' });
  const exitCode = suite.status;
  const counts = (suite.stdout || '')
    .split(/\r?\n/)
    .filter((line) => /^# (tests|pass|fail|skipped)/.test(line))
    .join(' ');
  report(
    exitCode === 0,
    'the suite passes on the WORKING TREE',
    'scripts/run-tests.mjs exit=' + exitCode + (counts === '' ? '' : '; ' + counts),
  );
  if (exitCode !== 0) {
    console.log('      the failing lines are above; a tag made on this tree would ship them');
  }
}

console.log('');
console.log(
  failed
    ? 'readouts: any `npm test` counts describe the WORKING TREE only - ' +
        tag +
        ' does not contain the uncommitted content listed above.'
    : 'readouts: the working tree and ' + tag + ' have the same tracked content, so test counts describe both.',
);
console.log(
  green
    ? 'This run did both: the bytes above, and scripts/run-tests.mjs on the WORKING TREE. Both readings describe\n' +
        'the same tree only when the tree is clean - a green suite on a dirty tree says nothing about the tag.'
    : 'This script does not run the tests. Fresh bytes and passing tests are different questions: a tag whose\n' +
        'tests are wrong is perfectly fresh, and that is exactly what went wrong tonight. Pass --green to answer\n' +
        'both, on one tree, in one run.',
);
process.exit(failed ? 1 : 0);
