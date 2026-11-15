#!/usr/bin/env node
/**
 * Test foundation for Aster.
 *
 * Why this shape: the project ships TypeScript, has `"type": "commonjs"`, and has no
 * test framework installed - and installing one is not allowed tonight. Node's built-in
 * `--experimental-strip-types` cannot carry this on its own: under `"type": "commonjs"`
 * a `.ts` file is treated as CommonJS, so a test file using `import` fails with
 * "Cannot use import statement outside a module".
 *
 * So: compile the test tree with the TypeScript that is already in node_modules, then run
 * the emitted JavaScript with the built-in `node:test`. No new dependency, no framework.
 *
 * The output goes to `.test-dist/`, never to `out/` - `out/` belongs to electron-vite and
 * to whatever the app is doing with it right now.
 *
 * Exit codes: 0 all tests passed, 1 some test failed, 2 the compile failed (nothing ran).
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.test-dist');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

if (!fs.existsSync(TSC)) {
  console.error(`cannot run tests: ${path.relative(ROOT, TSC)} is missing (dependencies not installed)`);
  process.exit(2);
}

// Start from an empty directory: a stale compiled test from a previous run would
// otherwise keep passing after its source was deleted.
fs.rmSync(OUT, { recursive: true, force: true });

const build = spawnSync(process.execPath, [TSC, '-p', path.join(ROOT, 'tsconfig.test.json')], {
  cwd: ROOT,
  encoding: 'utf8',
});
if (build.status !== 0) {
  console.error('test compile FAILED - nothing was run:');
  process.stderr.write(build.stdout || '');
  process.stderr.write(build.stderr || '');
  process.exit(2);
}

const compiled = path.join(OUT, 'tests');
if (!fs.existsSync(compiled)) {
  console.error('test compile produced no tests/ output - the include list and the test files disagree');
  process.exit(2);
}

// Pass the files explicitly. `node --test <dir>` was observed here to try loading the
// directory as a module ("Cannot find module ...\.test-dist\tests"), which reports one
// fake failure and hides the real ones.
const files = fs
  .readdirSync(compiled)
  .filter((name) => name.endsWith('.test.js'))
  .map((name) => path.join(compiled, name))
  .sort();

if (files.length === 0) {
  console.error(`no *.test.js files under ${path.relative(ROOT, compiled)} - the suite is empty`);
  process.exit(2);
}

const run = spawnSync(process.execPath, ['--test', ...files], { cwd: ROOT, stdio: 'inherit' });
process.exit(run.status ?? 1);
