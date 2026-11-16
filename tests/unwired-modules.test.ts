/**
 * @kind detection
 *
 * "Written but never wired" - the single most expensive failure shape of this batch, now counted.
 *
 * It has happened five times today and every one was found by a person noticing:
 *
 *   `shortcuts.ts`            the table and the module, no caller
 *   `use-apply-appearance.ts` written twice, mounted once
 *   `withReferencedCollections` defined and never invoked (my own)
 *   `zoom-store.ts`           the whole zoom feature unreachable
 *   `page-commands.ts`        print / view-source / devtools, tests only
 *
 * A file with tests passes everything: typecheck, `npm test`, `build`. Nothing in the toolchain asks
 * "does anything call this". The compiler answers that question only within one file - and only for
 * unused *locals*, which is why `noUnusedLocals` catches the sixth case and not these five.
 *
 * So: count importers. A module with no non-test source importing it is either an entry point (listed
 * below with a reason) or dead weight, and the difference is a decision somebody has to make out loud.
 *
 * Two directions, always. A recorded module that later gains an importer reds too - otherwise the
 * record quietly claims "still unwired" long after the wiring landed, and the next reader trusts it.
 *
 * What this cannot see: a module imported but whose exported function is never called. That needs the
 * call site to be reasoned about, and `tests/find-bar-wiring.test.ts` shows the shape - count the calls,
 * not the imports, for the specific features worth it.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

const walk = (dir: string): string[] => {
  const absolute = path.join(REPO_ROOT, dir);
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return walk(rel);
    return /\.(ts|tsx)$/.test(entry.name) ? [rel] : [];
  });
};

const sources = (): Array<{ rel: string; text: string }> =>
  walk('src').map((rel) => ({ rel, text: readFileSync(path.join(REPO_ROOT, rel), 'utf8') }));

/**
 * Modules an app starts from, so nothing imports them by design.
 *
 * Two kinds, and the second kind is why the first run of this check reported `src/agent/index.ts` as
 * dead: it is imported by nobody *and* it is one of the three bundles in `electron.vite.config.ts`, forked
 * as `agent.js` by `utilityProcess`. "Reached by an import" is not the only form of reachability - a
 * build config can name an entry, and Electron can load a file by path.
 *
 * The config is read rather than copied into this list: an entry added there is picked up here, and an
 * entry removed stops being exempt. A hardcoded list would drift into excusing a module that the
 * bundler no longer builds.
 */
const ENTRY_POINTS: Record<string, string> = {
  'src/renderer/src/main.tsx': 'the renderer entry point; the html loads it, not a module',
  'src/renderer/src/vite-env.d.ts': 'a type declaration file; it exports nothing to import',
  'src/main/index.ts': 'the main-process entry point named in package.json',
  'src/preload/index.ts': 'the preload entry point Electron loads by path',
};

/** Entries named by the bundler config: `{ agent: resolve('src/agent/index.ts') }`. */
const configuredEntries = (): string[] => {
  const config = readFileSync(path.join(REPO_ROOT, 'electron.vite.config.ts'), 'utf8');
  return [...config.matchAll(/resolve\(\s*'([^']+\.tsx?)'\s*\)/g)].map((match) => match[1]);
};

/**
 * Modules that are written, tested and deliberately not wired yet - each mid-flight in a lane that
 * needs another file to change first.
 *
 * These are records, not permissions. The reason field is the load-bearing part: it names what the
 * wiring is waiting on, so whoever reads this list can tell "waiting on preload" from "forgotten".
 */
const AWAITING_WIRING: Record<string, string> = {
  'src/main/zoom-store.ts':
    'the zoom arithmetic and its store are complete and tested; the feature is reachable only once index.ts registers aster:zoom:read and aster:zoom:write and browser-manager applies the factor to the view',
  'src/main/page-commands.ts':
    'print, view-source and devtools are complete and tested; the ids are not in the action table yet, so no key or menu item reaches runPageCommand',
};

const MIN_REASON_WORDS = 12;

/**
 * Whether `text` imports the module at `rel`.
 *
 * Two spellings, and the second one is why the first draft of this check reported `src/agent/index.ts`
 * as dead: a directory index is imported as `from '../agent'`, with no file name in the string at all.
 * A matcher that only knows `from './zoom-store'` would keep calling an imported module unwired, and a
 * false "dead code" report costs exactly the trust that makes the true ones worth reading.
 */
const importsModule = (text: string, rel: string): boolean => {
  const base = path.basename(rel).replace(/\.(ts|tsx)$/, '');
  const folder = path.basename(path.posix.dirname(rel));
  const names = base === 'index' ? [folder] : [base];
  const pattern = (name: string): RegExp =>
    new RegExp("from\\s+['\"][^'\"]*/" + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "['\"]");
  return names.some((name) => pattern(name).test(text));
};

test('every module is imported by something, or says why it is not', () => {
  const all = sources();
  const unwired: string[] = [];

  const entries = new Set([...Object.keys(ENTRY_POINTS), ...configuredEntries()]);
  assert.ok(entries.size >= 4, 'only ' + entries.size + ' entry points were found; if the scan broke, every entry would look dead');

  for (const { rel } of all) {
    if (entries.has(rel)) continue;
    if (rel.endsWith('.d.ts')) continue;

    const importers = all.filter((other) => other.rel !== rel && importsModule(other.text, rel));
    if (importers.length === 0) unwired.push(rel);
  }

  const unrecorded = unwired.filter((rel) => AWAITING_WIRING[rel] === undefined);
  assert.deepEqual(
    unrecorded.sort(),
    [],
    'these modules are imported by nothing but a test, so the code in them cannot run:\n  ' +
      unrecorded.map((rel) => rel + '\n    (record it in AWAITING_WIRING with what the wiring waits on, or delete it)').join('\n  '),
  );
});

test('a module recorded as unwired has actually been wired since, and must be removed', () => {
  const all = sources();
  const wired: string[] = [];

  for (const rel of Object.keys(AWAITING_WIRING)) {
    const importers = all.filter((other) => other.rel !== rel && importsModule(other.text, rel));
    if (importers.length > 0) wired.push(rel + ' -> ' + importers.map((entry) => entry.rel).join(', '));
  }

  assert.deepEqual(
    wired,
    [],
    'these records say "not wired yet" but the module has an importer - delete the record:\n  ' + wired.join('\n  '),
  );

  for (const [rel, reason] of Object.entries(AWAITING_WIRING)) {
    assert.ok(
      reason.trim().split(/\s+/).length >= MIN_REASON_WORDS,
      rel + ': the reason is too short to say what the wiring waits on',
    );
  }
});
