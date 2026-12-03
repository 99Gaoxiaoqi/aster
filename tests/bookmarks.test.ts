/**
 * @kind regression
 *
 * Bookmarks: the store keeps what was saved, the page shows it, and neither one trusts the other.
 *
 * Two failure shapes are worth pinning before the feature is wired:
 *
 *   A bookmark that is not a link. `url` is both the identity and the target, so a value that cannot be
 *   navigated to - `javascript:`, a local path, an internal page - is refused at the door rather than
 *   rendered into an `href`. The page is html built by string concatenation, so the only defence is
 *   refusing the value and escaping what is left.
 *
 *   A page that renders user text without escaping. The title comes from the page being bookmarked,
 *   which means a stranger controls it. `renderBookmarksPage` takes `escape` as an argument precisely
 *   so this can be tested with a recorder: the test does not check that escaping "looks right", it
 *   checks that every user-supplied value passes through the function before it reaches the string.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * Every scratch directory this file creates, so the run can remove them.
 *
 * A test that leaves directories behind in %TEMP% is a test that slowly fills the machine it runs on. The
 * defect next door is worse - a test that leaves a WORLD-WRITABLE directory behind - but the class is the
 * same one: the test creates something and nobody owns cleaning it up.
 */
const createdDirs: string[] = [];
const scratchDir = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
};

import { after } from 'node:test';

after(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory that will not delete must not turn a green run red; it is litter, not a result.
    }
  }
});

import { BookmarkStore, sanitizeBookmarks } from '../src/main/bookmark-store';
import { BOOKMARKS_CSS, renderBookmarksPage } from '../src/main/bookmarks-page';

const scratch = (): string => scratchDir('aster-bookmarks-');

/** A real escaper, so the rendering tests see what the app would see. */
const escape = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

test('a missing file is an empty list, and reading does not create it', () => {
  const file = path.join(scratch(), 'bookmarks.json');
  const store = new BookmarkStore(file);
  assert.deepEqual(store.list(), []);
  assert.equal(store.count(), 0);
  assert.equal(existsSync(file), false);
});

test('a bookmark survives a restart, newest first', () => {
  const file = path.join(scratch(), 'bookmarks.json');
  const store = new BookmarkStore(file);
  store.add('https://example.com/a', 'A', 1_000);
  store.add('https://example.com/b', 'B', 2_000);

  const reopened = new BookmarkStore(file);
  assert.deepEqual(
    reopened.list().map((entry) => entry.url),
    ['https://example.com/b', 'https://example.com/a'],
    'bookmarks came back in the wrong order, or did not come back',
  );
  assert.equal(reopened.list()[0].title, 'B');
});

test('saving the same url twice moves it up instead of adding a row', () => {
  const store = new BookmarkStore(path.join(scratch(), 'bookmarks.json'));
  store.add('https://example.com/a', 'A', 1_000);
  store.add('https://example.com/b', 'B', 2_000);
  const again = store.add('https://example.com/a', 'A renamed', 3_000);

  assert.equal(store.count(), 2);
  assert.equal(again?.title, 'A renamed');
  assert.deepEqual(
    store.list().map((entry) => entry.url),
    ['https://example.com/a', 'https://example.com/b'],
    'the re-saved url did not move to the top',
  );
});

test('a url that cannot be navigated to is refused, not stored', () => {
  const store = new BookmarkStore(path.join(scratch(), 'bookmarks.json'));
  for (const url of [
    'javascript:alert(1)',
    'file:///C:/Windows/System32/drivers/etc/hosts',
    'aster://history',
    '',
    '   ',
    'not a url at all',
  ]) {
    assert.equal(store.add(url, 'x'), null, url + ' was accepted as a bookmark');
  }
  assert.equal(store.count(), 0);
});

test('a title is optional, and an empty one becomes the url rather than a blank row', () => {
  const store = new BookmarkStore(path.join(scratch(), 'bookmarks.json'));
  const saved = store.add('https://example.com/page', '   ');
  assert.equal(saved?.title, 'https://example.com/page');
});

test('a hand-edited file cannot smuggle a row in', () => {
  const clean = sanitizeBookmarks([
    { url: 'https://ok.example/', title: 'ok', addedAt: 1 },
    { url: 'javascript:alert(1)', title: 'bad', addedAt: 2 },
    { url: 'https://dup.example/', title: 'first', addedAt: 3 },
    { url: 'https://dup.example/', title: 'second', addedAt: 4 },
    { url: 42, title: 'not a string', addedAt: 5 },
    { url: 'https://missing-time.example/', title: 'x' },
  ]);

  assert.deepEqual(
    clean.map((entry) => entry.url),
    ['https://ok.example/', 'https://dup.example/'],
  );
  assert.equal(clean[1].title, 'first', 'the duplicate was kept instead of the first occurrence');
});

test('a truncated file reads as "nothing saved" instead of throwing at startup', () => {
  const file = path.join(scratch(), 'bookmarks.json');
  writeFileSync(file, '[{"url":"https://example.com/","title":"half', 'utf8');
  assert.deepEqual(new BookmarkStore(file).list(), []);
});

test('removing a bookmark is durable, and removing an absent one is not an error', () => {
  const file = path.join(scratch(), 'bookmarks.json');
  const store = new BookmarkStore(file);
  store.add('https://example.com/a', 'A', 1_000);

  assert.equal(store.remove('https://example.com/a'), true);
  assert.equal(store.remove('https://example.com/a'), false);
  assert.deepEqual(new BookmarkStore(file).list(), []);
});

test('no temp file is left behind by a write', () => {
  const dir = scratch();
  new BookmarkStore(path.join(dir, 'bookmarks.json')).add('https://example.com/', 'x');
  assert.deepEqual(
    readFileSync(path.join(dir, 'bookmarks.json'), 'utf8').includes('example.com'),
    true,
    'the file does not contain what was saved',
  );
  assert.deepEqual(
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('node:fs').readdirSync(dir).filter((name: string) => name.endsWith('.tmp')),
    [],
  );
});

test('the page escapes every value that came from a page', () => {
  const seen: string[] = [];
  const recording = (value: string): string => {
    seen.push(value);
    return escape(value);
  };

  const html = renderBookmarksPage({
    bookmarks: [{ url: 'https://evil.example/?a=1&b=2', title: '<img src=x onerror=alert(1)>', addedAt: 1 }],
    notice: '',
    escape: recording,
    style: ':root { --ink: #000; }',
  });

  assert.ok(seen.includes('<img src=x onerror=alert(1)>'), 'the title never reached the escaper');
  assert.ok(!html.includes('<img'), 'the title was rendered as markup');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the escaped title is not in the output');
  assert.ok(!/[^-]&b=2/.test(html), 'the url was placed in an attribute without escaping its ampersand');
});

test('the remove link survives a url with a query string', () => {
  const html = renderBookmarksPage({
    bookmarks: [{ url: 'https://example.com/search?q=a&b=c', title: 'q', addedAt: 1 }],
    notice: '',
    escape,
    style: '',
  });

  const match = /class="remove" href="([^"]+)"/.exec(html);
  assert.ok(match !== null, 'no remove link was rendered');
  const href = match[1];
  // Two encodings for two readers: percent-encoding for the request, html-escaping for the attribute.
  assert.ok(href.startsWith('?action=remove&url='), 'the remove link does not name the action: ' + href);
  assert.ok(!href.includes('&b=c'), 'the url was not percent-encoded before being put in the link');
  assert.ok(!href.includes('confirm=yes'), 'the row link deletes on the first press');
});

test('a first press asks, and only the second one carries confirm=yes', () => {
  const pending = { url: 'https://example.com/?a=1&b=2', title: '<b>keep me</b>' };
  const html = renderBookmarksPage({ bookmarks: [], notice: '', pending, escape, style: '' });
  assert.match(html, /class="confirm"/, 'the confirmation bar is missing');
  assert.ok(!html.includes('<b>keep me</b>'), 'the pending title was rendered as markup');
  assert.match(html, /确认移除/);
  const confirm = /class="danger" href="([^"]+)"/.exec(html);
  assert.ok(confirm !== null, 'the confirmation has no second press');
  assert.ok(confirm[1].includes('confirm=yes'), 'the confirmation link does not confirm anything');
  assert.ok(confirm[1].includes('url=https%3A%2F%2Fexample.com%2F%3Fa%3D1%26b%3D2'), 'the url was not round-tripped');

  const plain = renderBookmarksPage({ bookmarks: [], notice: '', escape, style: '' });
  assert.doesNotMatch(plain, /class="confirm"/, 'a page nobody pressed anything on is asking for confirmation');
});

test('an empty list says so instead of rendering an empty list', () => {
  const html = renderBookmarksPage({ bookmarks: [], notice: '', escape, style: '' });
  assert.match(html, /还没有书签/, 'the empty state is missing');
  assert.doesNotMatch(html, /<ul class="items">/, 'an empty list element was rendered');
});

test('the notice is escaped too, because it can quote what the user asked to remove', () => {
  const html = renderBookmarksPage({ bookmarks: [], notice: '<b>not found</b>', escape, style: '' });
  assert.ok(!html.includes('<b>not found</b>'), 'the notice was rendered as markup');
  assert.ok(html.includes('&lt;b&gt;not found&lt;/b&gt;'));
});

test('the page rules never reintroduce the palette', () => {
  // A hex literal here would be a third copy of a colour that `styles.css` already owns, and the
  // inline-theme-parity check only reads the two <style> blocks in index.ts - it would never see this
  // one. So the rule is stated where the temptation is: variables only, no literals.
  const literals = BOOKMARKS_CSS.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  assert.deepEqual(literals, [], 'BOOKMARKS_CSS contains colour literals; use the variables the caller passes in');

  // And it must actually be used, or the page renders as an unstyled list.
  const html = renderBookmarksPage({ bookmarks: [{ url: 'https://example.com/', title: 'x', addedAt: 1 }], notice: '', escape, style: '' });
  assert.match(html, /<ul class="items">/, 'the list markup the rules target is gone');
});

test('query matches title and url, case-insensitively, and an empty query returns everything', () => {
  const store = new BookmarkStore(path.join(scratch(), 'bookmarks.json'));
  store.add('https://Example.com/Path', 'Example Page', 1);
  store.add('https://other.test/docs', 'Other Docs', 2);

  assert.deepEqual(store.query('example').map((entry) => entry.url), ['https://Example.com/Path']);
  assert.deepEqual(store.query('DOCS').map((entry) => entry.url), ['https://other.test/docs'], 'the url is searchable too');
  assert.equal(store.query('   ').length, 2, 'an empty search is the whole list, not an empty one');
  assert.deepEqual(store.query('nothing-saved-matches'), []);
});

test('a search with no matches says so, instead of claiming nothing was ever saved', () => {
  const html = renderBookmarksPage({ bookmarks: [], notice: '', query: 'cats', escape, style: '' });
  assert.match(html, /没有匹配的书签/);
  assert.doesNotMatch(html, /还没有书签/, 'a failed search is not an empty library');
  assert.match(html, /href="aster:\/\/bookmarks"/, 'the way back to the full list is missing');
});

test('the search box carries the current query, escaped, so the page round-trips', () => {
  const html = renderBookmarksPage({
    bookmarks: [{ url: 'https://example.com/', title: 'x', addedAt: 1 }],
    notice: '',
    query: '"><script>alert(1)</script>',
    escape,
    style: ''
  });
  assert.ok(html.includes('value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'), 'the query was not escaped');
  assert.ok(!html.includes('<script>alert(1)</script>'), 'the query was rendered as markup');
});
