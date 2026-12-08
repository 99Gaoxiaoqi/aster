/**
 * @kind regression
 *
 * One fact - "is this URL the blank new-tab page" - was answered three times in three files, and two
 * of the three answers were wrong in the same way.
 *
 * Chromium stores `aster://newtab` as `aster://newtab/`. So `url === 'aster://newtab'` is never true
 * for a loaded tab, and every check written that way silently filtered nothing:
 *
 *   browser-manager.ts  sessionState() saved blank tabs it meant to skip
 *   chrome.tsx          the address bar showed `aster://newtab/` instead of staying empty
 *   (the first report, Walter's, was in the closed-tab stack)
 *
 * Three files, one wrong idea, found three separate times. That is the shape this file exists for:
 * a comparison against the new-tab URL is either routed through the single predicate or it is wrong.
 *
 * Two assertions, and they pull in opposite directions on purpose:
 *   1. no equality comparison with the new-tab URL, outside the recorded exemptions;
 *   2. exactly as many predicate definitions as the record says - fewer means somebody merged and
 *      should delete the record, more means a fourth copy was born.
 *
 * **What this check promises, and what it does not.** It reads text, not meaning, so it cannot promise
 * "nothing decides the blank-tab question by comparing urls any more". It promises the smaller thing:
 * nobody writes `=== 'aster://newtab'`, or compares through a same-file alias of that literal, again.
 * Not caught, and demonstrated rather than assumed: `['aster://newtab', 'aster://newtab/'].includes(url)`,
 * a concatenated string, a value read from settings, or a helper that returns one of those. Walter's
 * injection showed the original version also missed `url === PROBE_NEW_TAB`; the alias expansion below
 * closes that spelling and nothing beyond it - bypassing this now costs one small refactor, which is
 * still a person deciding to do it, and that is the whole claim.
 *
 * The bug class closes where the meaning is pinned: behavioural tests on the predicate itself
 * (`aster://newtab` / `aster://newtab/` / `aster://newtab?x=1` / a foreign scheme / a prefix trap). Those
 * need the predicate to live somewhere importable - `src/shared/` - which is why the definition count
 * above is recorded rather than enforced at one: the day it is merged is the day this fence becomes a
 * three-line reminder and the behavioural table takes over.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const SRC = 'src';

const walk = (dir: string): string[] => {
  const absolute = path.join(REPO_ROOT, dir);
  const entries = readdirSync(absolute, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return walk(rel);
    return /\.(ts|tsx)$/.test(entry.name) ? [rel] : [];
  });
};

const sources = (): Array<{ rel: string; text: string }> =>
  walk(SRC).map((rel) => ({ rel, text: readFileSync(path.join(REPO_ROOT, rel), 'utf8') }));

/** Comments describe this bug, so they must not be counted as instances of it. */
const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/**
 * Identifiers in this file that were assigned the new-tab URL, so a comparison spelled through one of
 * them can be read as the comparison it is.
 *
 * Without this the check only knew three spellings - the two literals and `NEW_TAB_URL` - and Walter
 * demonstrated the hole with one line: `const PROBE_NEW_TAB = 'aster://newtab'` then
 * `url === PROBE_NEW_TAB` passed all 162 tests. Same bug, same meaning, different name. A check that
 * knows the names of things instead of the values of things is a spelling test.
 */
const aliasesOfNewTab = (text: string): string[] =>
  [...text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*['"`]aster:\/\/newtab\/?['"`]/g)]
    .map((match) => match[1])
    // `NEW_TAB_URL` is already one of the spellings EQUALITY knows, so expanding it would only
    // rewrite the recorded exemption into a shape its own record does not describe.
    .filter((name) => name !== 'NEW_TAB_URL');

const withAliasesExpanded = (text: string): string =>
  aliasesOfNewTab(text).reduce(
    (out, name) => out.replace(new RegExp('\\b' + name + '\\b(?![\\w$])', 'g'), "'aster://newtab'"),
    text,
  );

/**
 * Equality against the new-tab URL, in any of its spellings.
 *
 * The constant `NEW_TAB_URL` is in here too: it holds the unnormalised form, so comparing a loaded
 * url to it has the same bug with a nicer name. That is the trap - `NEW_TAB_URL` reads like the
 * canonical value and is the one Chromium never reports.
 */
const EQUALITY =
  /(===|!==|==|!=)\s*('aster:\/\/newtab'|`aster:\/\/newtab`|NEW_TAB_URL)|(?:'aster:\/\/newtab'|`aster:\/\/newtab`|NEW_TAB_URL)\s*(===|!==|==|!=)/g;

/**
 * The comparisons that survive on purpose, each with the reason it is not the bug.
 *
 * `src/main/browser-manager.ts:128` compares `options.url` - a value this code just built or was
 * given - not a url Chromium reported. That distinction is real but invisible at the call site, and
 * it is exactly how the other three were written. It is recorded rather than exempted silently, so
 * the next person to touch that line has to decide again.
 */
const RECORDED: Array<{ rel: string; text: string; reason: string }> = [
  {
    rel: 'src/main/browser-manager.ts',
    text: "title: shellPage !== null ? '' : url === NEW_TAB_URL ? 'New tab' : url",
    reason:
      'this url is built from options.url or falls back to the constant, so it is never the loaded trailing-slash form; switching it to the predicate would also be correct, and this record can be deleted when someone does',
  },
];

const MIN_REASON_WORDS = 12;

test('no equality comparison with the new-tab url survives outside the recorded ones', () => {
  const found: Array<{ rel: string; text: string }> = [];
  for (const { rel, text } of sources()) {
    for (const match of withAliasesExpanded(withoutComments(text)).matchAll(EQUALITY)) {
      found.push({ rel, text: match[0].trim() });
    }
  }

  const unrecorded = found.filter(
    (hit) =>
      !RECORDED.some(
        (record) => record.rel === hit.rel && withAliasesExpanded(record.text).includes(hit.text.split('?')[0]!.split('\n')[0]!.trim()),
      ),
  );

  assert.deepEqual(
    unrecorded.map((hit) => hit.rel + '  ' + hit.text),
    [],
    'these compare a url to the new-tab URL by equality; Chromium stores `aster://newtab/`, so they never match:\n  ' +
      unrecorded.map((hit) => hit.rel + '  ' + hit.text).join('\n  '),
  );
});

test('every recorded comparison still exists, so a fix cannot leave a false record behind', () => {
  const all = sources();
  const stale = RECORDED.filter((record) => {
    const file = all.find((entry) => entry.rel === record.rel);
    return file === undefined || !file.text.includes(record.text);
  });

  assert.deepEqual(
    stale.map((record) => record.rel + '  ' + record.text),
    [],
    'these recorded comparisons are gone, so the records no longer describe anything - delete them:\n  ' +
      stale.map((record) => record.rel).join('\n  '),
  );

  for (const record of RECORDED) {
    assert.ok(
      record.reason.trim().split(/\s+/).length >= MIN_REASON_WORDS,
      record.rel + ': the reason for keeping an equality comparison is too short to be one',
    );
  }
});

/**
 * How many places define the predicate.
 *
 * Recorded at two because that is today's truth: the main process and the renderer each have one.
 * Adding a third copy reds here, and merging them into `src/shared/` also reds - which is the point.
 * A check that only complained about growth would let the record sit there claiming a duplication
 * that no longer exists.
 *
 * When this fails, the message - not the test name - says which direction it failed in, and the two
 * directions need opposite repairs: "a new copy was added" means delete the copy, "somebody merged
 * them" means raise the number. Read the message first; the instinct to delete code is wrong half the
 * time here.
 */
const RECORDED_DEFINITIONS = 2;

test('the new-tab predicate is defined as often as the record says', () => {
  const definitions = sources()
    .map(({ rel, text }) => ({ rel, count: [...withoutComments(text).matchAll(/const\s+NEW_TAB_PATTERN\s*=/g)].length }))
    .filter((entry) => entry.count > 0);

  const total = definitions.reduce((sum, entry) => sum + entry.count, 0);
  assert.equal(
    total,
    RECORDED_DEFINITIONS,
    total > RECORDED_DEFINITIONS
      ? 'a new copy of the new-tab predicate was added (now ' +
        total +
        ', recorded ' +
        RECORDED_DEFINITIONS +
        ' in ' +
        definitions.map((entry) => entry.rel).join(', ') +
        '); one fact, one definition'
      : 'the predicate is defined ' +
        total +
        ' time(s) but ' +
        RECORDED_DEFINITIONS +
        ' were recorded, so somebody merged them - raise RECORDED_DEFINITIONS to 1 or delete this check',
  );
});

/**
 * The two copies are tolerated only while they are the same pattern.
 *
 * Recorded duplication is a fence, not an endorsement: it says "two copies exist and someone knows".
 * The risk the record cannot see is that the copies drift, and that risk is not hypothetical - a
 * relaxation of the main-process copy a few minutes before this was written (`?(?:/|[?#]|$)`) left the
 * renderer copy at the old `/?$`, which means the session filter would skip `aster://newtab?x=1` while
 * the address bar showed it.
 *
 * So: same pattern or red. And the pattern itself is run against the eight urls the batch agreed on,
 * because a pattern is the part of the predicate that carries the meaning.
 *
 * What this cannot check: the code *around* the pattern. `isNewTabUrl()` could call the regex and then
 * ignore the result. That needs the predicate to be importable, which is a change in another lane.
 */

test('both copies of the pattern answer the same way, or two surfaces disagree about the same url', () => {
  const found = patternDefinitions();
  assert.equal(
    found.length,
    RECORDED_DEFINITIONS,
    'the scan found ' + found.length + ' pattern definitions; the record says ' + RECORDED_DEFINITIONS,
  );

  const distinct = [...new Set(found.map((entry) => '/' + entry.source + '/' + entry.flags))];
  assert.equal(
    distinct.length,
    1,
    'the copies have drifted apart:\n  ' +
      found.map((entry) => entry.rel + '  /' + entry.source + '/' + entry.flags).join('\n  '),
  );
});

/** What the batch decided a new-tab url is. Susan ran these by hand; a hand reading is not a gate. */
const NEW_TAB_URLS: Array<[string, boolean]> = [
  ['aster://newtab', true],
  ['aster://newtab/', true],
  ['aster://newtab/?x=1', true],
  ['aster://newtab?x=1', true],
  ['aster://newtab#a', true],
  ['aster://newtab-other', false],
  ['aster://newtabx', false],
  ['https://newtab', false],
];

test('the pattern answers the agreed urls the agreed way', () => {
  const found = patternDefinitions();
  assert.ok(found.length >= 1, 'no NEW_TAB_PATTERN found, so this table judged nothing');

  for (const entry of found) {
    const pattern = new RegExp(entry.source, entry.flags);
    for (const [url, expected] of NEW_TAB_URLS) {
      assert.equal(
        pattern.test(url),
        expected,
        entry.rel + ' answers ' + url + ' with ' + !expected + '; the batch decided ' + expected,
      );
    }
  }
});
/**
 * The extractor, as a function of a string, so it can be checked against a fixed sample.
 *
 * Walter's rule, which this exists to obey: an assertion that compares two *extracted* values is
 * weakest exactly where it looks strongest - when the extractor is wrong, both copies are usually
 * wrong the same way, and "identical" comes out green. The first version of this regex used a lazy
 * `(.+?)` and stopped at the first `\/`, reading both patterns as `^aster:\`; the drift check passed
 * and only the neighbouring url table, which threw on an invalid RegExp, exposed it.
 *
 * So the extractor gets its own sample: literal in, literal out. If someone simplifies the regex
 * again, this reds immediately instead of waiting for a file that happens to contain an escaped slash
 * in the same breath as a neighbouring throw.
 */
const extractPatternDefinitions = (text: string): Array<{ source: string; flags: string }> =>
  [...withoutComments(text).matchAll(/const\s+NEW_TAB_PATTERN\s*=\s*\/((?:\\\/|[^\/\n])*)\/([a-z]*)/g)].map((match) => ({
    source: match[1],
    flags: match[2],
  }));

const patternDefinitions = (): Array<{ rel: string; source: string; flags: string }> =>
  sources().flatMap(({ rel, text }) => extractPatternDefinitions(text).map((entry) => ({ rel, ...entry })));

test('the pattern extractor reads a fixed sample the way an eye does', () => {
  const sample = String.raw`const NEW_TAB_PATTERN = /^a\/(?:b|c)$/g` + '\n';

  assert.deepEqual(
    extractPatternDefinitions(sample),
    [{ source: String.raw`^a\/(?:b|c)$`, flags: 'g' }],
    'the extractor no longer returns the whole pattern for a sample containing an escaped slash; every comparison built on it is now between two equal-looking mistakes',
  );

  // A sample with no pattern must yield nothing rather than a partial match: "found something" and
  // "found the right thing" are different answers, and only one of them is useful above.
  assert.deepEqual(extractPatternDefinitions('const OTHER = /^x$/'), [], 'the extractor matched a pattern that is not NEW_TAB_PATTERN');
});
