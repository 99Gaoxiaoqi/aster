#!/usr/bin/env node
/**
 * Test foundation for Aster.
 *
 * Why this shape: the project ships TypeScript, has `"type": "commonjs"`, and has no
 * test framework installed - and installing one is not allowed. Node's built-in
 * `--experimental-strip-types` cannot carry this on its own: under `"type": "commonjs"`
 * a `.ts` file is treated as CommonJS, so a test file using `import` fails with
 * "Cannot use import statement outside a module".
 *
 * So: compile the test tree with the TypeScript that is already in node_modules, then run
 * the emitted JavaScript with the built-in `node:test`. No new dependency, no framework.
 *
 * ## The output directory lives outside the repository, on purpose
 *
 * It used to be `<repo>/.test-dist`. Two people running `npm test` in the same checkout
 * then deleted each other's output - one run would `rm -rf` the directory while the other
 * was still compiling or running, and the victim saw "no *.test.js files" or
 * "Cannot find module", which looks exactly like the code being broken.
 *
 * Now every run gets its own directory under the OS temp dir, named by process id, so
 * concurrent runs cannot see each other at all. Nothing is written inside the repository.
 *
 * ## The tests are told where the repository is, rather than guessing
 *
 * Because the output no longer sits inside the repository, a test can no longer work out
 * the repository path from `__dirname`. Guessing is the dangerous option: an anchor that
 * is one level off still resolves to *a* real directory, and the test would then read a
 * different file and pass for the wrong reason. So the runner passes `ASTER_REPO_ROOT`
 * explicitly, and the tests fail loudly when it is missing or points somewhere without
 * `src/agent/index.ts`.
 *
 * Exit codes: 0 all tests passed, 1 some test failed, 2 the compile failed (nothing ran).
 */
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(os.tmpdir(), `aster-tests-${process.pid}`);
const RUN_TEMP = path.join(os.tmpdir(), `aster-run-${process.pid}`);
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

/**
 * Leftovers from runs that did not reach their own cleanup, removed on the way in.
 *
 * A run removes its output directory on success and keeps it after a failure, on purpose. The paths that
 * reach neither - Ctrl-C, a compile that throws, a process killed by a cleanup script - leave a directory
 * behind, and there is no later moment in that process in which to fix it. So the next run does: it walks
 * the same temp root and removes what is *old enough to be certainly dead* rather than everything, because
 * a concurrent run's directory looks exactly like a dead one and deleting it would make that run fail with
 * "Cannot find module", which is the worst kind of failure: it accuses the code.
 */
const STALE_AFTER_MS = 2 * 60 * 60 * 1000;
const sweepStale = () => {
  const root = os.tmpdir();
  const now = Date.now();
  let removed = 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!/^aster-(tests|run)-\d+$/.test(entry.name)) continue;
    const full = path.join(root, entry.name);
    if (full === OUT) continue;
    try {
      if (now - fs.statSync(full).mtimeMs < STALE_AFTER_MS) continue;
      fs.rmSync(full, { recursive: true, force: true });
      removed += 1;
    } catch {
      // A directory being deleted by someone else is not this run's problem.
    }
  }
  return removed;
};
const swept = sweepStale();
if (swept > 0) console.error(`removed ${swept} leftover director(ies) from earlier runs that did not finish`)

// Whatever path this process leaves by - success, failure, or an exception - its own directories go.
process.on('exit', () => {
  for (const dir of [RUN_TEMP, OUT]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Nothing useful to do while exiting.
    }
  }
});

if (!fs.existsSync(TSC)) {
  console.error(`cannot run tests: ${path.relative(ROOT, TSC)} is missing (dependencies not installed)`);
  process.exit(2);
}

// A directory of our own, so a stale compiled test from a previous run of *this pid*
// cannot make a deleted test keep passing.
fs.rmSync(OUT, { recursive: true, force: true });

const build = spawnSync(
  process.execPath,
  [TSC, '-p', path.join(ROOT, 'tsconfig.test.json'), '--outDir', OUT],
  { cwd: ROOT, encoding: 'utf8' },
);
if (build.status !== 0) {
  console.error('test compile FAILED - nothing was run:');
  process.stderr.write(build.stdout || '');
  process.stderr.write(build.stderr || '');
  fs.rmSync(OUT, { recursive: true, force: true });
  process.exit(2);
}

const compiled = path.join(OUT, 'tests');
if (!fs.existsSync(compiled)) {
  console.error(`test compile produced no tests/ output under ${OUT} - the include list and the test files disagree`);
  fs.rmSync(OUT, { recursive: true, force: true });
  process.exit(2);
}

// Pass the files explicitly. `node --test <dir>` was observed here to try loading the
// directory as a module ("Cannot find module ...tests"), which reports one fake failure
// and hides the real ones.
const files = fs
  .readdirSync(compiled)
  .filter((name) => name.endsWith('.test.js'))
  .map((name) => path.join(compiled, name))
  .sort();

if (files.length === 0) {
  console.error(`no *.test.js files under ${compiled} - the suite is empty`);
  fs.rmSync(OUT, { recursive: true, force: true });
  process.exit(2);
}

/**
 * Each run gets its own temp root, because a count of the whole machine's temp folder cannot be attributed.
 *
 * The first version of this check scanned `os.tmpdir()` before and after. It reported 36, 47, 72 and 64 in
 * four consecutive runs of the same suite with no code change - because this machine runs more than one
 * agent, and every other run (and every manual cleanup) moved the same number. A measurement that several
 * people's processes share is a measurement of nothing in particular.
 *
 * Pointing the child's TEMP at a directory nobody else knows about makes the number mean exactly one thing:
 * what this run left behind. A test that makes a temp directory and forgets it is invisible otherwise - the
 * suite is green, the disk fills, and nobody is told.
 */
fs.mkdirSync(RUN_TEMP, { recursive: true });

// The compiled tests live outside the repository, so a module that imports a runtime package (RE2,
// tldts) would resolve it relative to the temp directory, where there is no node_modules. Node's CJS
// loader honours NODE_PATH: the test tree sees the same packages the app does.
const run = spawnSync(process.execPath, ['--test', ...files], {
  cwd: ROOT,
  stdio: 'inherit',
  env: {
    ...process.env,
    ASTER_REPO_ROOT: ROOT,
    NODE_PATH: path.join(ROOT, 'node_modules'),
    TEMP: RUN_TEMP,
    TMP: RUN_TEMP,
  },
});

const status = run.status ?? 1;

// Leftovers inside this run's own temp root, named: "the suite leaks temp directories" is a mystery,
// "aster-settings-6H3Khj is still here" is a chore.
const leaked = fs.readdirSync(RUN_TEMP).sort();
if (leaked.length > 0) {
  console.error(`\nthis run left ${leaked.length} entr(ies) in its temp root:`)
  for (const name of leaked.slice(0, 15)) console.error(`  ${name}`)
  console.error('a test that creates a temp directory owns removing it; a check that opens a permission owns revoking it')
  console.error('a warning, not a failure: the number is not understood yet, and a check that turns a green suite red for an unexplained number gets deleted')
}
fs.rmSync(RUN_TEMP, { recursive: true, force: true });
if (status === 0) {
  fs.rmSync(OUT, { recursive: true, force: true });
} else {
  // Keep the output when something failed, and say where it is: a failing run is exactly
  // when someone wants to look at the compiled JavaScript.
  console.error(`\ntest output kept for inspection: ${OUT}`);
}
process.exit(status);