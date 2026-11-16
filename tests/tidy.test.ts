/**
 * @kind regression
 *
 * The three tidying rules, each pinned in both directions before anything calls them.
 *
 * P2 is deliberately rules-only: nothing in the app shortens a title or renames a download yet, so
 * "does the tab strip look tidier" cannot be checked here and is not claimed. What can be checked is
 * that each rule fires on the shape it is for and does not fire on a real title that merely looks
 * like it could be tidied - which is the failure mode this whole file exists for. A tidier that eats
 * `GitHub - foo/bar: fix` is worse than no tidier at all, and that cannot be caught by pressing keys.
 *
 * The negative cases are not invented shapes. `(3) 微信`, `GitHub - foo/bar: fix` and
 * `example.com - 登录` are the three kinds of title that show up on this machine every day: a badge, a
 * path with a colon, and a Chinese page name after a separator.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { shouldClean, tidyFilename, tidyTitle } from '../src/main/tidy';

test('a leading unread counter is removed from a tab title', () => {
  // The shape every messaging site uses: a badge in front, the page name after.
  assert.equal(tidyTitle('(3) 微信'), '微信');
  assert.equal(tidyTitle('[12] Slack'), 'Slack');
  assert.equal(tidyTitle('（7）QQ'), 'QQ');
  // No space after the badge is just as common as one.
  assert.equal(tidyTitle('(3)微信'), '微信');
});

test('a title that uses separators is left alone', () => {
  // These are the page's own words. A rule that stripped "everything before the first separator" or
  // "everything after a colon" would look correct on the badge case and quietly destroy all three.
  assert.equal(tidyTitle('GitHub - foo/bar: fix'), 'GitHub - foo/bar: fix');
  assert.equal(tidyTitle('example.com - 登录'), 'example.com - 登录');
  assert.equal(tidyTitle('C++: 模板与泛型 - 笔记'), 'C++: 模板与泛型 - 笔记');
});

test('a title made only of a badge keeps its badge instead of becoming empty', () => {
  // `(3) ` is what a page reports between navigations. An empty tab label is worse than the badge.
  assert.equal(tidyTitle('(3) '), '(3)');
  assert.equal(tidyTitle(''), '');
});

test('characters Windows refuses are replaced in a download name', () => {
  // Slash and colon are the two that actually appear in page titles; both become spaces so the words
  // stay apart and the existing hyphens keep their meaning.
  assert.equal(tidyFilename('GitHub - foo/bar: fix'), 'GitHub - foo bar fix');
  assert.equal(tidyFilename('a<b>c"d|e?f*g'), 'a b c d e f g');
});

test('a download name that is already valid is not rewritten', () => {
  assert.equal(tidyFilename('报告-2026.pdf'), '报告-2026.pdf');
  assert.equal(tidyFilename('setup 1.2.3.exe'), 'setup 1.2.3.exe');
});

test('a name Windows reserves for a device is escaped, with or without an extension', () => {
  // These open a device instead of a file on Windows; the download appears to succeed and the file is
  // not there.
  assert.equal(tidyFilename('con.txt'), '_con.txt');
  assert.equal(tidyFilename('NUL'), '_NUL');
  assert.equal(tidyFilename('lpt1.log'), '_lpt1.log');
  // Only the exact reserved words: a name that merely starts with one is fine.
  assert.equal(tidyFilename('console.log'), 'console.log');
});

test('a download name with nothing left after cleaning falls back instead of being empty', () => {
  assert.equal(tidyFilename('???'), 'download');
  assert.equal(tidyFilename('   '), 'download');
  // Windows drops a trailing dot, so a name that ends in one does not round-trip.
  assert.equal(tidyFilename('notes.'), 'notes');
});

test('cleaning tabs is off when the threshold is zero or negative', () => {
  const now = 1_700_000_000_000
  // Off is not "immediately": a zero here is the setting the user turns off, not a zero-minute timer.
  assert.equal(shouldClean(now - 86_400_000, now, 0), false);
  assert.equal(shouldClean(now - 86_400_000, now, -5), false);
});

test('a tab is cleaned only once it has been idle for the whole threshold', () => {
  const now = 1_700_000_000_000
  const minutes = 30
  assert.equal(shouldClean(now - 29 * 60_000, now, minutes), false);
  assert.equal(shouldClean(now - 30 * 60_000, now, minutes), true);
  assert.equal(shouldClean(now - 31 * 60_000, now, minutes), true);
});

test('a timestamp from the future does not read as very old', () => {
  // A clock change or a restored session file produces these; closing a tab someone is looking at is
  // not recoverable, so the safe reading is "not idle".
  const now = 1_700_000_000_000
  assert.equal(shouldClean(now + 60_000, now, 1), false);
  assert.equal(shouldClean(Number.NaN, now, 1), false);
  assert.equal(shouldClean(now - 60_000, Number.NaN, 1), false);
});

test('the idle sweep is off at 0 and never fires on a tab that is fresher than the setting', () => {
  // `0` is the default, and "off" must mean off: a sweep that treats 0 as "now" would unload every
  // background tab on the first tick after launch.
  const now = 1_000_000_000
  assert.equal(shouldClean(now, now, 0), false)
  assert.equal(shouldClean(now, now, -5), false)
  assert.equal(shouldClean(now, now, Number.NaN), false)
  assert.equal(shouldClean(now - 29 * 60_000, now, 30), false)
  assert.equal(shouldClean(now - 30 * 60_000, now, 30), true)
  // A clock that went backwards must not look like an infinitely idle tab.
  assert.equal(shouldClean(now + 60_000, now, 30), false)
})
