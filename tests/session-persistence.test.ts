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
 *   2. agent tabs are saved with `owner`/`openedBy` and blank new-tab pages still use a pattern -
 *      Chromium stores `aster://newtab` as `aster://newtab/`, so an equality check filters nothing;
 *   3. restore passes the whole saved tab through, including ownership and group.
 *
 * The old known gap - ownership written and dropped on restore - is gone: sessionState now writes
 * `owner`/`openedBy` and restore passes them through. The assertions below also keep private tabs out
 * and keep the blank-page pattern honest.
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
  assert.match(body, /owner\s*:/, 'sessionState() drops the current owner');
  assert.match(body, /openedBy\s*:/, 'sessionState() drops who opened an agent tab');
});

test('agent tabs are saved with ownership, and a blank new-tab page is recognised by pattern', () => {
  const body = sessionStateBody(read(MANAGER));
  assert.ok(body !== null, MANAGER + ' no longer has a sessionState() method');

  assert.match(
    body,
    /!\s*tab\.private/,
    'private tabs must still be excluded from the saved set',
  );
  assert.match(body, /agent:\s*tab\.agent/, 'agent ownership is not written into the saved tab');
  assert.doesNotMatch(body, /!\s*tab\.agent/, 'agent tabs are saved now; an old exclusion would drop their owner');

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

  // A blank page is kept when it carries state the user chose. Without this, pinning the new-tab page or
  // dropping it into a group would survive every push and vanish on the next restart.
  assert.match(
    body,
    /!isNewTabUrl\(tab\.url\)\s*\|\|\s*tab\.pinned\s*\|\|\s*tab\.groupId\s*!==\s*''/,
    'the blank-page filter no longer keeps the pages someone pinned or grouped',
  );
});

/**
 * The gap that used to live here - "ownership is written and then dropped on restore" - is closed.
 *
 * `restore()` now takes the whole session tab (`agent`, `group`, `pinned`, `groupId`) rather than a list
 * of urls, and the assertions below pin the call so a future simplification cannot silently reopen it.
 * The old shape was a record kept alive by a test whose only job was to notice the day it stopped being
 * true; that day arrived, so the record is gone rather than rewritten into a weaker claim.
 */
test('restore receives the whole saved tab, not just its url', () => {
  const main = read(MAIN)
  assert.ok(main.includes('restore('), MAIN + ' no longer calls restore(), so this check judged nothing')
  assert.match(
    main,
    /context\.browser\.restore\(saved\?\.tabs \?\? \[\], saved\?\.activeIndex \?\? 0, saved\?\.groups \?\? \[\]\)/,
    MAIN + ' passes something narrower than the saved session into restore(); ownership, pins or groups would be dropped',
  )
  assert.doesNotMatch(
    main,
    /saved\?\.tabs\.map\(\(tab\)\s*=>\s*tab\.url\)/,
    MAIN + ' maps the session back to urls before restoring, which drops ownership and group membership',
  )
})
