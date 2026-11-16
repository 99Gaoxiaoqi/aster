/**
 * @kind detection
 *
 * A `tsconfig.json` that is a **solution file** - `"files": []` plus `"references"` - compiles nothing
 * when you run `tsc -p tsconfig.json`. Type errors in the referenced projects are not reported, because
 * `tsc -p` does not build references; only `tsc -b` does. So this prints `exit 0` while checking zero
 * files, and that is indistinguishable from a clean project.
 *
 * It cost this session a wrong report: "the three configs are all clean" included the solution file,
 * while `tsconfig.node.json` was carrying two unused imports. The shape is the same one that bit the
 * contrast matrix (a check whose scope is empty says yes) - which is why it gets a test rather than a
 * note.
 *
 * What is asserted: every config the `typecheck` script runs must actually cover files, and the
 * solution file's references must be among the configs that get run. Nothing here compiles anything;
 * it reads the three JSON files and refuses a vacuous one.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

type Config = {
  files?: string[];
  include?: string[];
  references?: Array<{ path: string }>;
  extends?: string;
};

const readJson = <T>(rel: string): T => JSON.parse(readFileSync(path.join(REPO_ROOT, rel), 'utf8')) as T;

/** The `-p <config>` arguments the typecheck script passes to tsc. */
const typecheckConfigs = (): string[] => {
  const pkg = readJson<{ scripts: Record<string, string> }>('package.json');
  const script = pkg.scripts.typecheck ?? '';
  return [...script.matchAll(/-p\s+([^\s&|]+)/g)].map((match) => match[1]);
};

const coversFiles = (config: Config): boolean =>
  (config.files?.length ?? 0) > 0 || (config.include?.length ?? 0) > 0;

test('the typecheck script never runs a config that compiles nothing', () => {
  const configs = typecheckConfigs();
  assert.ok(configs.length >= 2, 'the typecheck script names ' + configs.length + ' configs; expected at least node and web');

  const empty = configs.filter((rel) => !coversFiles(readJson<Config>(rel)));
  assert.deepEqual(
    empty,
    [],
    'these configs are passed to tsc but cover no files, so they typecheck nothing:\n  ' + empty.join('\n  '),
  );
});

test('the solution config references exactly the configs the script runs', () => {
  const solution = readJson<Config>('tsconfig.json');
  const referenced = (solution.references ?? []).map((entry) => path.posix.normalize(entry.path.replace(/^\.\//, '')));
  const run = typecheckConfigs().map((rel) => path.posix.normalize(rel));

  assert.ok(referenced.length > 0, 'tsconfig.json has no references; if it is no longer a solution file, this test is stale');

  const notRun = referenced.filter((rel) => !run.includes(rel));
  assert.deepEqual(
    notRun,
    [],
    'tsconfig.json references projects that `npm run typecheck` does not compile, so their errors are invisible:\n  ' +
      notRun.join('\n  '),
  );
});
