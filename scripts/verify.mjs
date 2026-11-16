#!/usr/bin/env node
/**
 * One command that answers "is this tree safe to commit?".
 *
 * Tonight a commit message said "typecheck and build clean" while HEAD had a TS2678 error, and two
 * separate messages reported 194/194/0 (true) as if it covered the whole tree (it did not). Both
 * happened because the checks are four commands in three configs, so people run three of them and
 * quote the fourth number from memory.
 *
 * This script runs all of them and prints one line that either holds or does not:
 *
 *   VERIFY ok   typecheck 0/0/0   tests 194/194/0   tokens 0
 *
 * Anything quoting that line is quoting an exit code, not a recollection. It stops at the first
 * failure, because a later green does not undo an earlier red (a test run that cannot compile has
 * not run at all).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const run = (command, args) => {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    code: result.status ?? -1,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
};

const fail = (label, detail) => {
  console.error(`VERIFY FAILED at ${label}`);
  const lines = detail.split('\n').filter((line) => line.trim() !== '');
  for (const line of lines.slice(-25)) console.error(`  ${line}`);
  process.exit(1);
};

// 1. Every TypeScript config. A config whose project stops compiling means none of its files ran.
// 1. Every TypeScript config, one invocation each. `tsc -p a -p b` is not a multi-project run:
// it checks the first project and exits 0, so a combined call would report "0/0/0" for a tree
// where one config is red. This script made exactly that mistake before it was fixed.
const configs = ['tsconfig.node.json', 'tsconfig.web.json', 'tsconfig.test.json'];
for (const config of configs) {
  if (!existsSync(path.join(root, config))) fail(config, 'the config file does not exist');
  const result = run('npx', ['tsc', '-p', config, '--noEmit', '--pretty', 'false']);
  if (result.code !== 0) fail(`typecheck ${config}`, result.output);
}

// 2. The tests. The runner prints TAP-shaped totals; anything else means it did not get that far.
const tests = run('node', ['scripts/run-tests.mjs']);
if (tests.code !== 0) fail('tests', tests.output);

const count = (label) => {
  const match = tests.output.match(new RegExp(`^#\\s*${label}\\s+(\\d+)\\s*$`, 'm'));
  if (!match) fail(`tests (no "# ${label}" line)`, tests.output);
  return Number(match[1]);
};
const total = count('tests');
const passed = count('pass');
const failed = count('fail');
if (total === 0) fail('tests ran nothing', tests.output);
if (failed !== 0 || passed !== total) {
  fail('tests', `the runner exited 0 but reported ${passed}/${total} passed, ${failed} failed`);
}

// 3. Design tokens, which no TypeScript config looks at.
const tokens = run('node', ['scripts/check-tokens.mjs']);
if (tokens.code !== 0) fail('check-tokens', tokens.output);

const violation = tokens.output.match(/(\d+)\s+violation/i);
// A count that is missing is not a count of zero: the checker could have changed its wording, in
// which case "no line matched" and "nothing is wrong" look identical here and only one is true.
if (!violation) fail('check-tokens (no violation count in its output)', tokens.output);
const violations = Number(violation[1]);
if (violations !== 0) fail('check-tokens', tokens.output);

console.log(
  `VERIFY ok   typecheck ${configs.map(() => 0).join('/')}   tests ${passed}/${total}/${failed}   tokens ${violations}`,
);