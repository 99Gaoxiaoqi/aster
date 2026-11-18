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
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
 *
 * What membership MEANS, precisely, because the distinction changes what a status report may say:
 *
 *   in this table        no production code imports the module at all. Its rules have never run against a
 *                        real page, so the third layer of evidence (a real window) does not exist yet - it
 *                        is not "unverified", it is "has not happened".
 *   NOT in this table    some production code imports it. That says the file is no island; it says nothing
 *                        about whether the caller is reachable, reachable-but-unused, or exercised. Those
 *                        need their own evidence (the constructed-classes gate covers one of them).
 *
 * A module can therefore be green everywhere and still have no user-visible behaviour - which is exactly
 * the state a report must not describe as "implemented".
 */
// Empty: the ad-blocker engine and its store are on the request path now, so no record is honest.
const AWAITING_WIRING: Record<string, string> = {
  // Recorded from its author's report in #aster:#19 and the mount point the same message declared, not
  // invented here. The two channel names are quoted from that message because a reason that names a channel
  // is one a reader can check; "waiting on the UI" would not be.
  'src/main/browser-import.ts':
    'the scan and apply logic is finished and tested; nothing in production imports it yet. The wiring points are the first-run wizard in src/renderer/src/first-run.tsx, which is still a shell, and the two channels aster:import:scan and aster:import:apply, which are not registered in src/main/index.ts',
  // Recorded from its author's report in #aster:#18, with the wiring point this lane's own message named: the
  // presence module is a pure state machine and the main process is what has to hold the state, so the
  // missing piece is a channel in src/main/index.ts plus a push from browser-manager.ts on every transition.
  // Recorded from its author's plan in #aster:#18: the store is written and tested, and the wiring waits on the
  // activity page reading through it rather than through the jsonl file it reads now.
  'src/main/activity-store.ts':
    'the SQLite-backed store and its migration are finished and tested; nothing imports it yet, because src/main/index.ts still constructs the jsonl log and the activity page still reads that. The wiring point is the same read interface in src/main/index.ts plus an aster:activity:health channel for the migration progress, and the migration itself must run after the first frame rather than on the startup path',
  // Recorded while its author is still building it (L5, #aster:#20): the reason names the wiring point its own
  // lane declared, and the author can correct the wording when the module's shape settles.
  // L4's second half, which started the moment L3 fixed its write shape (#aster:#19): the reading and
  // deduplicating half exists and is tested, the channel that would call it does not yet.
  'src/main/history-import.ts':
    'the history reader and its de-duplication are finished and tested; nothing imports it, because the two import channels (aster:import:scan and aster:import:apply) are not registered in src/main/index.ts and the first-run wizard in src/renderer/src/first-run.tsx is still a shell. It reads a copy of the source database rather than the live file, so Chrome being open is not a failure mode',
  'src/main/login-state.ts':
    'the detection is being written and tested in its own lane, and nothing imports it yet: today the app answers "am I signed in" nowhere, and the only file that looks like an answer (signins.json) is written by code that nothing reads. The wiring points are src/main/index.ts and the page or panel that shows the answer, and the rule it must keep is that no cookie value is ever written down anywhere',
  'src/shared/agent-presence.ts':
    'the five-state machine is finished and tested; nothing imports it, because the state it describes is not tracked in production yet. The wiring points are an aster:agent:presence channel in src/main/index.ts and a push from src/main/browser-manager.ts on every transition - the renderer reads it and never computes it, so that the two cannot drift',
  'src/agent/external-permissions.ts':
    'the rules are finished and tested, and the spike drives them over a real stdio session, but nothing imports them yet: there is no MCP server to gate. The wiring point is a new aster:mcp:start channel in src/main/index.ts, which must not exist until the grant policy is approved - a gate with no caller is the correct state here, not an oversight',
  // Recorded from the reason its owner gave in #aster, not invented here: the filter rules are done and
  // tested, and the thing an import is waiting on is a three-line change in the page that renders them.
  // Two accounts of this record arrived within minutes and they named different blockers: the tab strip in
  // src/renderer/src/chrome.tsx (Noel's) and a boundary in tsconfig.web.json (Cindy's). Both are true, and
  // only one of them blocks: tsconfig.web.json includes src/renderer/** and src/shared/** only, so a
  // renderer file cannot import a module under src/main at all. The tab strip is not the missing piece - the
  // file has to be reachable from the renderer first. One record, so the table has one truth.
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
/**
 * The module specifiers this text imports **at runtime**.
 *
 * `import type { Bookmark } from './bookmark-store'` is erased before anything runs: it proves the two
 * files are related, not that the store is ever constructed. Counting it was the second false positive
 * this check produced (the first was `src/agent/index.ts`, which the bundler names as an entry) - and
 * the report it produced, "bookmark-store is wired", was exactly backwards: the page depends on the
 * store's type, the store depends on nothing.
 *
 * So: skip statements that are `import type`, and skip a brace list whose specifiers are all `type x`.
 */
const runtimeSpecifiers = (text: string): string[] => {
  const found: string[] = [];
  // The clause is everything between `import` and `from`: a default name, a brace list, or both.
  // Matching only brace lists missed `import App from './App'`, and the check then called the app's
  // own root file dead - a third false positive, and the loudest one.
  for (const match of text.matchAll(/import\s+([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g)) {
    const clause = match[1].trim();
    if (clause === '') continue;
    if (/^type\s/.test(clause)) continue;
    const braces = /\{([^}]*)\}/.exec(clause);
    const outside = clause.replace(/\{[^}]*\}/g, '').replace(/,/g, '').trim();
    const inside = (braces?.[1] ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '' && !entry.startsWith('type '));
    // A statement that names a value (default or non-type specifier) is a runtime import.
    if (outside === '' && inside.length === 0) continue;
    found.push(match[2]);
  }
  for (const match of text.matchAll(/import\s+['"]([^'"]+)['"]/g)) found.push(match[1]);
  return found;
};

/**
 * Whether a module has anything that runs.
 *
 * `src/renderer/src/bridge.ts` is 5 KB of `interface`, `type` and one `export {}` - it exists to give the
 * preload's api a name, and no line of it executes. Counting it as dead code was the third false
 * positive of this check (after the bundler entry `src/agent/index.ts` and default imports like
 * `import App from './App'`), and the pattern in all three is the same: "no importer" and "no runtime"
 * are different sentences.
 */
const hasRuntimeCode = (text: string): boolean =>
  /export\s+(?:const|let|var|function|class|async|default|enum)\b/.test(text.replace(/export\s*\{\s*\}/g, ''));

const importsModule = (text: string, rel: string): boolean => {
  const base = path.basename(rel).replace(/\.(ts|tsx)$/, '');
  const folder = path.basename(path.posix.dirname(rel));
  const names = base === 'index' ? [folder] : [base];
  const specifiers = runtimeSpecifiers(text);
  const pattern = (name: string): RegExp =>
    // `./page-commands.js` is a real ESM import; a matcher that demands a quote right after the
    // name reads it as no import at all, which is how this gate called a wired module dead.
    new RegExp('/' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\.(js|ts|tsx|jsx))?$');
  return specifiers.some((specifier) => names.some((name) => pattern(name).test(specifier)));
};

test('every module is imported by something, or says why it is not', () => {
  const all = sources();
  const unwired: string[] = [];

  const entries = new Set([...Object.keys(ENTRY_POINTS), ...configuredEntries()]);
  assert.ok(entries.size >= 4, 'only ' + entries.size + ' entry points were found; if the scan broke, every entry would look dead');

  for (const { rel, text } of all) {
    if (entries.has(rel)) continue;
    if (!hasRuntimeCode(text)) continue;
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

/**
 * The third direction of the same triangle, and the one that stayed green while it was wrong:
 *
 *   file → record   a module with no importer must be recorded      (the test below)
 *   record → wiring a record whose module has an importer is stale  (the test after this)
 *   record → file   a record pointing at a file that no longer exists
 *
 * The last one is a record that can never be satisfied and never complained: when `tab-groups` moved from
 * `src/main/` to `src/shared/`, the old key described a file that was gone and the gate stayed green, because
 * nothing ever checked that the path it was talking about was still there.
 */
test('a record points at a file that still exists', () => {
  const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
  const missing = Object.keys(AWAITING_WIRING).filter((rel) => !existsSync(path.join(REPO_ROOT, rel)));
  assert.deepEqual(
    missing,
    [],
    'these records point at files that no longer exist;\n' +
      'if the file moved, update the key; if it was removed, delete the record:\n  ' +
      missing.join('\n  '),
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

    // Length is not the only failure mode, and tonight it was not the one that mattered. A reason of the
    // right length that names the wrong place - "the address bar and the palette that would call it" - reads
    // as an explanation and sends the next person to a directory where nothing is missing. The gate cannot
    // check whether a reason is TRUE; it can require a pointer specific enough to be wrong: a repository
    // path or a channel name. A reason that names neither is a sentence, not a record.
    assert.match(
      reason,
      /(src\/[\w./-]+\.tsx?|aster:[\w:-]+)/,
      rel +
        ': the reason names no file and no channel, so nobody can check it - say where the wiring would go, ' +
        'as `src/...` or `aster:...`',
    );
  }
});
