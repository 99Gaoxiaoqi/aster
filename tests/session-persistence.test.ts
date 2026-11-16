/**
 * @kind regression
 *
 * What the session file promises, and the one promise it does not keep.
 *
 * `browser-manager.ts` cannot be imported under `node --test` (it imports `electron`), so this reads
 * the two files the behaviour lives in. That is weaker than calling the code, and it is the reason each
 * assertion below is written as a shape that only holds for one implementation: a filter that keeps
 * agent tabs, or a restore that starts passing ownership through, turns the exact line red.
 *
 * Three facts, in the order they happen:
 *   1. the save side writes ownership (`agent`, `group`) rather than leaving a reader to infer it;
 *   2. agent tabs and blank new-tab pages are not saved at all, and the new-tab test is a pattern -
 *      Chromium stores `aster://newtab` as `aster://newtab/`, so an equality check filters nothing;
 *   3. the restore side reads `url` only, so `agent` and `group` are written and then dropped.
 *
 * (3) is a **known gap, registered here on purpose**. It is not a decision that dropping ownership is
 * right; it is the fact that today it is dropped. Registering it makes the behaviour visible: whoever
 * fixes it has to delete the record, and whoever changes something else nearby is told what breaks.
 * The same rule as `RECORDED_DEVIATIONS` in the contrast matrix: a record that cannot rot is a record
 * nobody is reading.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const MANAGER = 'src/main/browser-manager.ts';
const MAIN = 'src/main/index.ts';

/** The body of `sessionState()`, from its opening brace to the first closing one at method depth. */
const sessionStateBody = (source: string): string | null => {
  const start = source.indexOf('sessionState()');
  if (start === -1) return null;
  const lines = source.slice(start).split('\n');
  const body: string[] = [];
  for (const line of lines.slice(1)) {
    body.push(line);
    if (line.trim() === '}' && body.length > 1) break;
  }
  return body.join('\n');
};

test('the session file says who owned each tab instead of leaving it to be inferred', () => {
  const body = sessionStateBody(read(MANAGER));
  assert.ok(body !== null, MANAGER + ' no longer has a sessionState() method, so nothing is saved');

  assert.match(
    body,
    /agent\s*:/,
    'sessionState() maps tab records without an `agent` field; the saved file then says nothing about ownership',
  );
  assert.match(
    body,
    /group\s*:/,
    'sessionState() maps tab records without a `group` field; the saved file then loses which group a tab was in',
  );
});

test('agent tabs are not saved, and a blank new-tab page is recognised by pattern', () => {
  const body = sessionStateBody(read(MANAGER));
  assert.ok(body !== null, MANAGER + ' no longer has a sessionState() method');

  assert.match(
    body,
    /!\s*tab\.agent/,
    'the saved set no longer excludes agent tabs; agent scratch space would reappear as user tabs after a restart',
  );

  // The regression this pins: `tab.url !== NEW_TAB_URL` is always true because Chromium stores the
  // trailing slash, so the check silently filtered nothing and blank tabs came back after a restart.
  assert.doesNotMatch(
    body,
    /tab\.url\s*!==?\s*NEW_TAB_URL|NEW_TAB_URL\s*!==?\s*tab\.url/,
    'the blank-tab check compares the url to the constant again; Chromium stores `aster://newtab/`, so that comparison never matches',
  );
  assert.match(
    body,
    /isNewTabUrl\(|NEW_TAB_PATTERN/,
    'the blank-tab check no longer uses the pattern helper, which is the only form that matches both spellings',
  );
});

/**
 * A gap that is real today, written down so it cannot change silently.
 *
 * `present` returns whether the gap still exists. The two assertions around it are deliberately
 * opposite: a gap that closed must fail (so the record gets deleted rather than becoming a stale claim
 * that ownership is still dropped), and a gap that was never recorded must not exist in the first place.
 */
const KNOWN_GAPS: Array<{ id: string; where: string; present: (sources: { main: string; manager: string }) => boolean; reason: string }> = [
  {
    id: 'ownership is written and then dropped on restore',
    where: MAIN + ' passes `session.tabs.map((tab) => tab.url)` into restore()',
    present: ({ main }) => /\.restore\(\s*\n?\s*session\.tabs\.map\(\(tab\)\s*=>\s*tab\.url\)/.test(main),
    reason:
      'restore() takes urls only, so a tab that was saved with agent:true comes back as a user tab; fixing it means the restore signature carries ownership, which is a change to two files the batch has not agreed on',
  },
];

test('the ownership gap and the code agree, in both directions', () => {
  const sources = { main: read(MAIN), manager: read(MANAGER) };
  assert.ok(sources.main.includes('restore('), MAIN + ' no longer calls restore(), so this check judged nothing');

  const closed = KNOWN_GAPS.filter((gap) => !gap.present(sources));
  assert.deepEqual(
    closed.map((gap) => gap.id),
    [],
    'these recorded gaps no longer exist, so their records are now false claims - delete them:\n  ' +
      closed.map((gap) => gap.id + '\n    at ' + gap.where).join('\n  '),
  );

  for (const gap of KNOWN_GAPS) {
    assert.ok(
      gap.reason.trim().split(/\s+/).length >= 12,
      gap.id + ': the reason is too short to say why the gap is tolerated',
    );
  }
});
