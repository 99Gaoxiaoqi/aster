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
 * Exit codes: 0 all tests passed, 1 some test failed, 2 the compile/plan failed (nothing ran),
 * 3 a child could not start or the run exceeded its ceiling (no verdict: see below).
 *
 * ## Batching: a command that cannot start is not a suite result
 *
 * Measured 2026-12-16: at 386 files, passing every absolute compiled path to one `node --test` crossed
 * Windows' command-line limit. `spawnSync` returned `ENAMETOOLONG`; only the separately-run motion file
 * executed, and the old runner still printed a `combined` line from those 12 tests. A command that never
 * starts must fail the run and suppress the total, not look like a small green suite.
 *
 * So concurrent files are split by a file cap and a conservative command-length cap. Every batch must
 * start, exit 0 and produce a complete TAP summary before the one final `combined` line is printed.
 * `--batch-size 1` is the self-check: it must produce one batch per test file with the same total.
 *
 * ## The ceiling: a suite that hangs must not look like a suite that is still working
 *
 * Measured 2026-12-11 (#70): a test file whose promise never settles left the whole suite with no
 * output and no exit - the shape that reads as "the machine is slow" or "my command was wrong".
 * Before this, nothing in this file bounded that: `spawnSync` was called with no `timeout`, so a
 * wedged child blocked this process forever, and the only report a reader got was silence.
 *
 * Two bounds, and they answer different questions:
 *
 * - `--test-timeout` (per test, 5 minutes) is the one that ENDS the run normally. Node cancels the
 *   test and names the file that owns it, so the suite exits 1 with `not ok … <file>.test.js` in the
 *   output. Measured on a fixture that never settles: `failureType: 'testTimeoutFailure'`, the file
 *   name in the subtest line, exit 1 after 3.0 s with a 3 s ceiling. This is the primary mechanism.
 * - `spawnSync.timeout` (whole run, 15 minutes) is a backstop for the case where node itself stops
 *   reporting: a worker that will not spawn, a runner bug, a process killed mid-write. It cannot name
 *   the file (the reporters buffer a file's result until that file finishes - measured: at 10 s into a
 *   hang the TAP report contained only the files that had already completed), so it reports what it
 *   knows: the run is over, no file finished it, and where the compiled output is.
 *
 * The per-test number is not a performance threshold. It is 5 minutes because the slowest single file
 * in this suite is well under one, and a ceiling that a healthy file could reach would turn a slow
 * machine into a red suite. It is overridable with `ASTER_TEST_TIMEOUT_MS` so that the hang fixture
 * above can prove the mechanism in seconds instead of minutes; the default is what production uses.
 *
 * ## The concurrency is pinned, because the default reports failures that are not code
 *
 * `node --test` starts `CPU - 1` child processes by default - 7 to 8 on this machine. With other agents
 * running, that ran out of memory and 102 test files died before executing (`exitCode 3221225794`,
 * `0xC0000142` STATUS_DLL_INIT_FAILED). The same compiled output at concurrency 3 finished 1914 pass /
 * 0 fail. A number that depends on how much memory is free is not a reading, it is a coin toss, so the
 * default here is the conservative 3 and `--concurrency N` overrides it. `NODE_OPTIONS=--test-concurrency`
 * cannot be used instead: node refuses that flag in the environment and exits immediately.
 */
import { spawnSync } from 'node:child_process';
import { acquireBenchLock } from './bench-lock.mjs';
import { DEFAULT_MAX_COMMAND_CHARS, DEFAULT_MAX_FILES_PER_BATCH, splitTestBatches } from './lib/test-batches.mjs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

/**
 * Arguments are parsed before the runner touches the tree, the temp directories or the compiler.
 *
 * The old parser only looked for `--concurrency`; `--help` fell through and started the whole suite,
 * which is exactly the shape this runner is supposed to prevent. A flag that asks a question must not
 * start a two-minute run.
 */
const USAGE = `run-tests: compile the test tree and run it with node:test

Usage: node scripts/run-tests.mjs [--concurrency N] [--batch-size N]

  --concurrency N   number of test files to run at once (default 3)
  --batch-size N    maximum test files per node --test child (default 40, command-length capped)
  -h, --help        print this text; no tests run
  --version         print the runner version; no tests run

Unknown flags exit 2 without compiling or running anything.`;

let requestedConcurrency = null;
let requestedBatchSize = null;
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (arg === '-h' || arg === '--help') {
    console.log(USAGE);
    process.exit(0);
  }
  if (arg === '--version') {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(`run-tests ${pkg.version}`);
    process.exit(0);
  }
  if (arg === '--concurrency') {
    const value = Number(process.argv[i + 1]);
    if (!Number.isInteger(value) || value < 1) {
      console.error('--concurrency needs a whole number of 1 or more');
      process.exit(2);
    }
    requestedConcurrency = value;
    i += 1;
    continue;
  }
  if (arg === '--batch-size') {
    const value = Number(process.argv[i + 1]);
    if (!Number.isInteger(value) || value < 1) {
      console.error('--batch-size needs a whole number of 1 or more');
      process.exit(2);
    }
    requestedBatchSize = value;
    i += 1;
    continue;
  }
  console.error(`unknown option: ${arg}`);
  console.error(USAGE);
  process.exit(2);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(os.tmpdir(), `aster-tests-${process.pid}`);
const RUN_TEMP = path.join(os.tmpdir(), `aster-run-${process.pid}`);
const MODULE_LINK = path.join(OUT, 'node_modules');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

// The compiled tree lives outside the repository, but an ESM `import()` does not honour NODE_PATH.
// Pointing a link at the repository's node_modules lets Node find runtime packages from the temp tree
// without copying them. The link is removed before OUT is deleted, so recursive cleanup cannot walk
// into the real dependency tree through it.
const removeModuleLinkAt = (directory) => {
  const link = path.join(directory, 'node_modules')
  try {
    fs.unlinkSync(link)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      try {
        fs.rmdirSync(link)
      } catch (directoryError) {
        if (directoryError.code !== 'ENOENT') return false
      }
    }
  }
  return true
}
const removeOutput = () => {
  if (removeModuleLinkAt(OUT)) fs.rmSync(OUT, { recursive: true, force: true })
}

/**
 * How many test files run at once. Three by default: see the header for the run that lost 102 files
 * to the default. The number is printed with the result, because a `0 fail` without it is a claim
 * about this machine's free memory rather than about the code.
 */
const CONCURRENCY = requestedConcurrency ?? 3;
/** A hard file cap plus the command-length cap below; either one can end a batch. */
const BATCH_SIZE = requestedBatchSize ?? DEFAULT_MAX_FILES_PER_BATCH;
const gigabytes = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/**
 * The two ceilings. See "The ceiling" in the header for why there are two and what each can report.
 *
 * The per-test one is overridable only so the hang fixture can be verified in seconds; the override is
 * printed with the run line, because a ceiling nobody can see is the next version of the same silence.
 */
const DEFAULT_TEST_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_RUN_TIMEOUT_MS = 15 * 60 * 1000;

const positiveMs = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1000) {
    console.error(`${name} needs a whole number of milliseconds, at least 1000`);
    process.exit(2);
  }
  return value;
};

const TEST_TIMEOUT_MS = positiveMs('ASTER_TEST_TIMEOUT_MS', DEFAULT_TEST_TIMEOUT_MS);
const RUN_TIMEOUT_MS = positiveMs('ASTER_RUN_TIMEOUT_MS', DEFAULT_RUN_TIMEOUT_MS);
const benchLock = acquireBenchLock({
  purpose: 'suite',
  command: `node ${path.normalize(process.argv[1])} ${process.argv.slice(2).join(' ')}`.trim()
})
if (!benchLock.ok) {
  console.error(benchLock.raw)
  console.error(`BENCH_LOCK_CONFLICT: ${benchLock.reason}; two simultaneous runs make the numbers invalid`)
  process.exit(2)
}
if (benchLock.warning) console.error(benchLock.warning)
process.on('exit', benchLock.release)
const releaseOnSignal = (code) => { benchLock.release(); process.exit(code) }
process.on('SIGINT', () => releaseOnSignal(130))
process.on('SIGTERM', () => releaseOnSignal(143))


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
      if (!removeModuleLinkAt(full)) continue;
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
  try {
    removeOutput()
  } catch {
    // Nothing useful to do while exiting.
  }
  try {
    fs.rmSync(RUN_TEMP, { recursive: true, force: true });
  } catch {
    // Nothing useful to do while exiting.
  }
});

if (!fs.existsSync(TSC)) {
  console.error(`cannot run tests: ${path.relative(ROOT, TSC)} is missing (dependencies not installed)`);
  process.exit(2);
}

// A directory of our own, so a stale compiled test from a previous run of *this pid*
// cannot make a deleted test keep passing.
removeOutput()

const build = spawnSync(
  process.execPath,
  [TSC, '-p', path.join(ROOT, 'tsconfig.test.json'), '--outDir', OUT],
  { cwd: ROOT, encoding: 'utf8' },
);
if (build.status !== 0) {
  console.error('test compile FAILED - nothing was run:');
  process.stderr.write(build.stdout || '');
  process.stderr.write(build.stderr || '');
  removeOutput()
  process.exit(2);
}

const compiled = path.join(OUT, 'tests');
if (!fs.existsSync(compiled)) {
  console.error(`test compile produced no tests/ output under ${OUT} - the include list and the test files disagree`);
  removeOutput()
  process.exit(2);
}

try {
  fs.symlinkSync(path.join(ROOT, 'node_modules'), MODULE_LINK, process.platform === 'win32' ? 'junction' : 'dir')
} catch (error) {
  console.error(`cannot expose node_modules to the compiled tests: ${error instanceof Error ? error.message : String(error)}`)
  removeOutput()
  process.exit(2)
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
  removeOutput()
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
// tldts) would resolve it relative to the temp directory, where there is no node_modules. A link at
// OUT/node_modules serves ESM resolution (which ignores NODE_PATH), and NODE_PATH remains set for CJS.
console.log(`# run concurrency=${CONCURRENCY} free-memory=${gigabytes(os.freemem())} files=${files.length}`)
console.log(`# ceiling per-test=${TEST_TIMEOUT_MS}ms run=${RUN_TIMEOUT_MS}ms`)

/*
 * A timing gate cannot share a machine with other test files. `motion-gates` measures frames on a real
 * headless Chrome; while three test files run at once, the measurement window contains other people's work,
 * and the gate reports it as the page's cost. Measured 2026-12-14: the same tree in isolation gave 16.8ms
 * frames and no long task three times in a row; inside the concurrent suite it once read a long task.
 *
 * So the file is named here and run after the batch, alone. The list is explicit rather than inferred from
 * "looks like it measures time", because a rule that guesses would quietly pull in the next file that
 * happens to touch a timer, and each addition costs the whole suite a serial segment.
 *
 * This bounds one source of interference - this repository's own suite - and not the machine: another
 * build, another agent's run, still shares the hardware. That half has no reading today, so it is not
 * claimed.
 */
const SERIAL_TESTS = ['motion-gates.test.js']
const serial = files.filter((file) => SERIAL_TESTS.includes(path.basename(file)))
const concurrent = files.filter((file) => !serial.includes(file))
for (const name of SERIAL_TESTS) {
  if (!serial.some((file) => path.basename(file) === name)) {
    console.error(`# serial: ${name} is named in SERIAL_TESTS but no compiled test file matches it`)
    process.exit(2)
  }
}
const baseEnv = {
  ...process.env,
  ASTER_REPO_ROOT: ROOT,
  NODE_PATH: path.join(ROOT, 'node_modules'),
  TEMP: RUN_TEMP,
  TMP: RUN_TEMP
}
const commandReservedChars = [
  process.execPath,
  `--test-concurrency=${CONCURRENCY}`,
  `--test-timeout=${TEST_TIMEOUT_MS}`,
  '--test'
].reduce((sum, argument) => sum + argument.length + 3, 0)

let concurrentBatches
try {
  concurrentBatches = splitTestBatches(concurrent, {
    maxFilesPerBatch: BATCH_SIZE,
    maxCommandChars: DEFAULT_MAX_COMMAND_CHARS,
    reservedChars: commandReservedChars
  })
} catch (error) {
  console.error(`# plan FAILED: ${error instanceof Error ? error.message : String(error)}`)
  console.error('nothing was run, and no combined line is printed without a plan')
  removeOutput()
  process.exit(2)
}

const plannedBatches = [
  ...concurrentBatches.map((batch, index) => ({ label: `concurrent ${index + 1}/${concurrentBatches.length}`, files: batch, concurrency: CONCURRENCY })),
  ...(serial.length > 0 ? [{ label: 'serial', files: serial, concurrency: 1 }] : [])
]
const SEGMENT_TOTAL = plannedBatches.length
let SEGMENT_INDEX = 1

// The plan is printed before anything runs: "the code splits the batch" is not the same claim as "this run
// split it", and only the second one can be checked by whoever reads the output.
console.log(
  `# plan: ${files.length} file(s) in ${SEGMENT_TOTAL} batch(es) (max-files=${BATCH_SIZE}, max-command-chars=${DEFAULT_MAX_COMMAND_CHARS}, concurrency=${CONCURRENCY}); ` +
    `${concurrentBatches.length} concurrent, ${serial.length} serial: ${serial.map((f) => path.basename(f)).join(', ')}`
)
const sizeCounts = new Map()
for (const batch of concurrentBatches) sizeCounts.set(batch.length, (sizeCounts.get(batch.length) ?? 0) + 1)
console.log(`# batch sizes: ${[...sizeCounts].map(([size, count]) => `${size}x${count}`).join(', ')}${serial.length > 0 ? `, 1x${serial.length} serial` : ''}`)
const summarise = (text) => {
  const out = { tests: 0, pass: 0, fail: 0, skipped: 0 }
  for (const line of text.split('\n')) {
    const m = /^# (tests|pass|fail|skipped) (\d+)$/.exec(line.trim())
    if (m) out[m[1]] = Number(m[2])
  }
  return out
}

const runSegment = ({ label, files: segmentFiles, concurrency }) => {
  // A reader who takes the first N lines of this log must land on a header, not on a number that looks
  // like a total. Two people read a segment summary as the whole suite on 2026-12-14, and both times the
  // number was green, so nothing complained.
  console.log(`# segment ${SEGMENT_INDEX++} of ${SEGMENT_TOTAL} (${label}): ${segmentFiles.length} file(s), concurrency=${concurrency}`)
  const child = spawnSync(
    process.execPath,
    [`--test-concurrency=${concurrency}`, `--test-timeout=${TEST_TIMEOUT_MS}`, '--test', ...segmentFiles],
    { cwd: ROOT, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, killSignal: 'SIGTERM', env: baseEnv }
  )
  if (child.stdout) process.stdout.write(child.stdout)
  if (child.stderr) process.stderr.write(child.stderr)
  return {
    label,
    status: child.status,
    signal: child.signal,
    error: child.error,
    stdout: child.stdout ?? '',
    stderr: child.stderr ?? '',
    counts: summarise(child.stdout ?? '')
  }
}

const runs = []
for (const batch of plannedBatches) {
  const result = runSegment(batch)
  runs.push(result)
  // A test failure still has a verdict; a child that never started does not. Keep going after the former
  // so one run reports every failing batch, but stop after the latter because the remaining commands are
  // not known to be runnable either.
  if (result.status === null) break
}

const total = ['tests', 'pass', 'fail', 'skipped'].reduce((acc, key) => {
  acc[key] = runs.reduce((sum, run) => sum + run.counts[key], 0)
  return acc
}, {})
const incompleteSummaries = runs.filter(
  (run) => run.counts.tests === 0 || run.counts.tests !== run.counts.pass + run.counts.fail + run.counts.skipped
)
// The exit status is the primary verdict, but the combined line is only allowed when the TAP
// summary also says zero failures. A future reporter or wrapper that exits 0 with `# fail > 0`
// must not turn into a green total.
const failedBatches = runs.filter(
  (run) => run.status !== 0 || run.counts.fail > 0 || incompleteSummaries.includes(run)
)
const killedRun = runs.find((run) => run.status === null && run.error?.code === 'ETIMEDOUT')
const spawnFailure = runs.find((run) => run.status === null && run !== killedRun)
const ranEveryBatch = runs.length === plannedBatches.length
const complete = ranEveryBatch && failedBatches.length === 0 && total.fail === 0

if (complete) {
  // Two or more TAP streams would leave a reader counting the wrong summary, so the total is printed once,
  // last, and only when every planned batch started and exited 0 with a complete TAP summary.
  console.log(
    `# combined: total from ${files.length} file(s) in ${plannedBatches.length} batch(es): ` +
      `${['tests', 'pass', 'fail', 'skipped'].map((k) => `${k} ${total[k]}`).join(' / ')}`
  )
} else {
  console.error('\n# combined line suppressed: the suite has no complete verdict')
  if (failedBatches.length > 0) console.error(`# failed batch(es): ${failedBatches.map((run) => run.label).join(', ')}`)
  if (!ranEveryBatch) console.error(`# batches not run: ${runs.length + 1}..${plannedBatches.length} of ${plannedBatches.length}`)
}

if (killedRun) {
  console.error(`\nthe ${killedRun.label} batch was killed after ${RUN_TIMEOUT_MS} ms: it produced no verdict, and "no verdict" is not "passed".`);
  console.error(`  signal=${String(killedRun.signal)} error=${String(killedRun.error && killedRun.error.code)}`);
  console.error('  the per-test ceiling should have ended this run and named the file first:');
  console.error(`  a file that reaches ${TEST_TIMEOUT_MS} ms is cancelled and reported by name;`);
  console.error('  reaching this line means node itself stopped reporting, not that one test was slow.');
  console.error(`  the compiled tests from this run are kept for inspection: ${OUT}`);
}
if (spawnFailure) {
  console.error(`\nthe ${spawnFailure.label} batch could not start: ${String(spawnFailure.error && spawnFailure.error.code)}`)
  if (spawnFailure.error && spawnFailure.error.message) console.error(`  ${spawnFailure.error.message}`)
  console.error('  a command that cannot start has no test verdict; later batches were not run')
}
if (incompleteSummaries.length > 0) {
  console.error(`\n# batch(es) with no complete TAP summary: ${incompleteSummaries.map((run) => run.label).join(', ')}`)
}

const killedByCeiling = killedRun !== undefined
const status = spawnFailure || killedByCeiling ? 3 : (complete ? 0 : 1);

// Leftovers inside this run's own temp root, named: "the suite leaks temp directories" is a mystery,
// "aster-settings-6H3Khj is still here" is a chore.
//
// Not after a kill. A run that was killed at its ceiling had no chance to clean up - the workers were
// still holding open handles when the signal arrived (measured: a killed run left an open SQLite
// `trace.db` behind) - so counting those entries as a leak would accuse the tests of the ceiling's
// doing. The check exists to catch a test that forgets its own directory, not to report a mangled run.
if (killedByCeiling) {
  console.error(`  this run's temp root is not checked for leaks - a killed run never reached its own cleanup: ${RUN_TEMP}`);
} else {
  const leaked = fs.readdirSync(RUN_TEMP).sort();
  if (leaked.length > 0) {
    console.error(`\nthis run left ${leaked.length} entr(ies) in its temp root:`)
    for (const name of leaked.slice(0, 15)) console.error(`  ${name}`)
    console.error('a test that creates a temp directory owns removing it; a check that opens a permission owns revoking it')
    console.error('a warning, not a failure: the number is not understood yet, and a check that turns a green suite red for an unexplained number gets deleted')
  }
}

// Removing this must never decide the verdict: after a kill the handles are still open, and an EBUSY
// thrown here would replace the exit code with the exception's (`uncaught` is 1, which reads as "a test
// failed"). Measured: that is exactly what happened before this guard existed.
try {
  fs.rmSync(RUN_TEMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
} catch (error) {
  console.error(`  the run's temp root could not be removed yet (${error.code}); it is ${RUN_TEMP}`);
}
// The result line carries the two facts that decide whether it means anything: how many files ran at
// once, and how much memory the machine had while they did.
console.log(`# result exit=${status} concurrency=${CONCURRENCY} free-memory=${gigabytes(os.freemem())}`)
if (status === 0) {
  removeOutput()
} else {
  // Keep the output when something failed, and say where it is: a failing run is exactly
  // when someone wants to look at the compiled JavaScript.
  console.error(`\ntest output kept for inspection: ${OUT}`);
}
process.exit(status);
