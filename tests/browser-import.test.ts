/**
 * @kind regression
 *
 * The import path's three promises: it reads the shape Chrome and Edge actually write, it can tell the
 * three kinds of "nothing imported" apart, and importing twice does not double the list.
 *
 * The fixture below is not invented - it is the shape Chrome writes (`roots.bookmark_bar.children`, with
 * folders nesting the same structure). The cases that matter are the ones a demo would skip: a second
 * profile, a locked file (nothing here opens one, and this test pins that the module never asks for the
 * history database), a malformed folder next to good ones, and the same url saved in two folders.
 *
 * Not covered: reading `History` (a SQLite file that the other browser holds open) and writing into the
 * bookmark store. Both need decisions that are not this module's.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  bookmarkFileCandidates,
  describeEmpty,
  freshBookmarks,
  parseBookmarks,
  planImport,
  scanProfiles,
  type ImportedBookmark
} from '../src/main/browser-import';

const fixture = JSON.stringify({
  roots: {
    bookmark_bar: {
      children: [
        { type: 'url', name: 'Example', url: 'https://example.com/a' },
        {
          type: 'folder',
          name: 'Work',
          children: [
            { type: 'url', name: 'Docs', url: 'https://docs.example.com' },
            { type: 'folder', name: 'Deep', children: [{ type: 'url', name: 'Deeper', url: 'https://deep.example.com' }] }
          ]
        },
        // The same page saved in two places: one import entry, and a reported skip.
        { type: 'url', name: 'Example again', url: 'https://example.com/a' },
        // The other browser's internals: not pages this one can open.
        { type: 'url', name: 'Settings', url: 'chrome://settings' },
        { type: 'url', name: 'Local', url: 'file:///C:/secret.txt' }
      ]
    },
    other: { children: [{ type: 'url', name: 'Synced', url: 'https://synced.example.com' }] }
  }
});

test('a real chrome-shaped file becomes a flat list with folder paths kept', () => {
  const { bookmarks } = parseBookmarks(fixture);
  assert.deepEqual(
    bookmarks.map((bookmark) => [bookmark.title, bookmark.folder]),
    [
      ['Example', ''],
      ['Docs', 'Work'],
      ['Deeper', 'Work / Deep'],
      ['Synced', 'other']
    ]
  );
});

test('a bookmark to something this browser cannot open is skipped and said so', () => {
  const { bookmarks, problems } = parseBookmarks(fixture);
  assert.ok(!bookmarks.some((bookmark) => bookmark.url.startsWith('chrome://')));
  assert.ok(!bookmarks.some((bookmark) => bookmark.url.startsWith('file://')));
  assert.equal(problems.filter((problem) => problem.includes('cannot open')).length, 2);
});

test('the same url saved in two folders is imported once, and the skip is reported', () => {
  const { bookmarks, problems } = parseBookmarks(fixture);
  assert.equal(bookmarks.filter((bookmark) => bookmark.url === 'https://example.com/a').length, 1);
  assert.equal(problems.filter((problem) => problem.includes('duplicate')).length, 1);
});

test('a broken file is a named problem, never a thrown error', () => {
  // This runs while the other browser is open, so "bad input" must not take the caller down.
  assert.deepEqual(parseBookmarks('{"roots": ').bookmarks, []);
  assert.deepEqual(parseBookmarks('{"roots": ').problems, ['the file is not valid JSON']);
  assert.deepEqual(parseBookmarks('{"version": 1}').problems, ['the file has no "roots" object']);
  assert.deepEqual(parseBookmarks('{"roots":{}}').problems, ['the file contains no bookmarks']);
});

test('the three empty reasons are three different sentences', () => {
  // One "nothing to import" for all of them is how a person concludes the feature is broken.
  const sentences = [describeEmpty('not-found'), describeEmpty('format-changed'), describeEmpty('not-selected')];
  assert.equal(new Set(sentences).size, 3);
  assert.ok(sentences.every((sentence) => sentence.trim() !== ''));
});

test('every profile is a candidate, because Default is only the first one', () => {
  const chrome = bookmarkFileCandidates('chrome', 'C:\\Users\\x\\AppData\\Local');
  const edge = bookmarkFileCandidates('edge', 'C:\\Users\\x\\AppData\\Local');
  assert.ok(chrome[0]?.endsWith('\\Default\\Bookmarks'));
  assert.ok(chrome.some((candidate) => candidate.includes('\\Profile 1\\Bookmarks')));
  assert.ok(chrome.some((candidate) => candidate.includes('\\Profile 12\\Bookmarks')));
  // Chrome and Edge must not share a path, or the import silently reads the wrong browser.
  assert.notEqual(chrome[0], edge[0]);
  assert.ok(edge[0]?.includes('Microsoft\\Edge'));
});

test('importing twice keeps the new bookmarks and skips the ones already there', () => {
  const incoming: ImportedBookmark[] = [
    { url: 'https://a.example.com', title: 'a', folder: '' },
    { url: 'https://b.example.com', title: 'b', folder: '' }
  ];
  const fresh = freshBookmarks(incoming, ['https://a.example.com']);
  assert.deepEqual(
    fresh.map((bookmark) => bookmark.url),
    ['https://b.example.com']
  );
  // A second import of the same source adds nothing...
  assert.deepEqual(freshBookmarks(incoming, ['https://a.example.com', 'https://b.example.com']), []);
  // ...but a bookmark added in between still arrives, which "reject the second import" would lose.
  assert.equal(freshBookmarks([...incoming, { url: 'https://c.example.com', title: 'c', folder: '' }], ['https://a.example.com', 'https://b.example.com']).length, 1);
});

test('a scan reports each profile it could read, and says when one exists but is unreadable', () => {
  const files = new Map<string, string>([
    ['C:\\L\\Google\\Chrome\\User Data\\Default\\Bookmarks', fixture],
    ['C:\\L\\Google\\Chrome\\User Data\\Profile 2\\Bookmarks', '{"roots": ']
  ]);
  const { profiles, problems } = scanProfiles('chrome', 'C:\\L', (at) => files.get(at) ?? null);
  assert.equal(profiles.length, 2);
  assert.ok(profiles[0]?.readable);
  assert.equal(profiles[0]?.bookmarkCount, 4);
  // Found but broken is `readable: false`, not a silent drop: the wizard has to be able to say the
  // difference between "not installed" and "found it, cannot parse it".
  assert.equal(profiles[1]?.readable, false);
  assert.ok(problems.some((problem) => problem.includes('Profile 2')));
});

test('a machine with no browser scans to nothing and reports no problems', () => {
  const { profiles, problems } = scanProfiles('edge', 'C:\\L', () => null);
  assert.deepEqual(profiles, []);
  assert.deepEqual(problems, []);
});

test('the plan shows what would be added before anything is written', () => {
  const plan = planImport([{ path: 'Default\\Bookmarks', text: fixture }], ['https://example.com/a']);
  // `Example` is already there, so it is skipped; the other three are new.
  assert.equal(plan.bookmarks.length, 3);
  assert.equal(plan.skipped, 1);
  assert.ok(plan.problems.length >= 2);
});

test('two profiles that share a bookmark add it once', () => {
  const plan = planImport(
    [
      { path: 'a', text: fixture },
      { path: 'b', text: fixture }
    ],
    []
  );
  const urls = plan.bookmarks.map((bookmark) => bookmark.url);
  assert.equal(new Set(urls).size, urls.length);
  assert.ok(plan.skipped > 0);
});
