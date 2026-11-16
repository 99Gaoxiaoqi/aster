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
    text: "title: url === NEW_TAB_URL ? 'New tab' : url",
    reason:
      'this url is built from options.url or falls back to the constant, so it is never the loaded trailing-slash form; switching it to the predicate would also be correct, and this record can be deleted when someone does',
  },
];

const MIN_REASON_WORDS = 12;

test('no equality comparison with the new-tab url survives outside the recorded ones', () => {
  const found: Array<{ rel: string; text: string }> = [];
  for (const { rel, text } of sources()) {
    for (const match of withoutComments(text).matchAll(EQUALITY)) {
      found.push({ rel, text: match[0].trim() });
    }
  }

  const unrecorded = found.filter(
    (hit) => !RECORDED.some((record) => record.rel === hit.rel && record.text.includes(hit.text.split('?')[0]!.split('\n')[0]!.trim())),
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
