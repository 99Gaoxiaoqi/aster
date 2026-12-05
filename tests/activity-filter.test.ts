/**
 * @kind regression
 *
 * The activity filter's one rule: it never hides a row it was not asked to hide.
 *
 * Every case here is a way the page could look empty, or full, for the wrong reason. The typo case is the
 * important one - an unknown `?kind=` must mean "every kind", because the alternative is a page that reads
 * as "nothing happened" when the log is full.
 *
 * Not covered: how the page is reached, and whether its links round-trip through the protocol handler. Those
 * are the page owner's layer three.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import type { ActivityEntry } from '../src/main/activity-log';
import {
  filterActivity,
  isExcluded,
  normaliseFilter,
  normalizeSiteInput,
  searchQuery
} from '../src/main/activity-filter';

const entry = (overrides: Partial<ActivityEntry> & { label: string }): ActivityEntry => ({
  at: Date.UTC(2026, 0, 2, 3, 4, 5),
  kind: 'tool',
  ok: true,
  ...overrides
});

const entries: ActivityEntry[] = [
  entry({ label: 'fetch_page', kind: 'tool', detail: 'github.com' }),
  entry({ label: '打开了 Example', kind: 'navigate', detail: 'https://example.com/a' }),
  entry({ label: '摘掉了相机权限', kind: 'permission', ok: false }),
  entry({ label: 'setup.exe', kind: 'download' })
];

test('no filter shows every entry, because hiding rows is not the default', () => {
  assert.equal(filterActivity(entries, {}).length, entries.length);
  assert.equal(filterActivity(entries, { kind: '', query: '   ' }).length, entries.length);
});

test('an unknown kind is no filter rather than no results', () => {
  // `?kind=tools` is a typo, and a typo must not read as "the log is empty".
  assert.equal(normaliseFilter({ kind: 'tools' }).kind, null);
  assert.equal(filterActivity(entries, { kind: 'tools' }).length, entries.length);
});

test('a kind filter keeps only that kind', () => {
  assert.deepEqual(
    filterActivity(entries, { kind: 'navigate' }).map((item) => item.label),
    ['打开了 Example']
  );
});

test('the query searches label and detail, and not the timestamp', () => {
  assert.deepEqual(filterActivity(entries, { query: 'GITHUB' }).map((item) => item.label), ['fetch_page']);
  assert.deepEqual(filterActivity(entries, { query: '相机' }).map((item) => item.label), ['摘掉了相机权限']);
  // Every entry's timestamp contains "2026"; matching it would make the search look broken.
  assert.deepEqual(filterActivity(entries, { query: '2026' }), []);
});

test('kind and query combine instead of one overriding the other', () => {
  assert.deepEqual(filterActivity(entries, { kind: 'tool', query: 'github' }).map((item) => item.label), ['fetch_page']);
  assert.deepEqual(filterActivity(entries, { kind: 'tool', query: 'example' }), []);
});

test('a private or sensitive page is never recorded, before anything reaches disk', () => {
  assert.equal(isExcluded('aster://newtab'), true)
  assert.equal(isExcluded('http://localhost:3000/'), true)
  assert.equal(isExcluded('https://paypal.com/checkout'), true)
  assert.equal(isExcluded('https://mail.google.com/'), false)
  // A sign-in path is the same sensitive fact on an otherwise ordinary site.
  assert.equal(isExcluded('https://example.com/account/security'), true)
  assert.equal(isExcluded('https://example.com/pricing'), false)
})

test('the user exclusion covers subdomains and accepts a pasted address', () => {
  assert.equal(isExcluded('https://docs.example.com/a', ['example.com']), true)
  assert.equal(isExcluded('https://notexample.com/a', ['example.com']), false)
  assert.equal(normalizeSiteInput('https://WWW.Example.com/path'), 'example.com')
  assert.equal(isExcluded('https://example.com/a', ['https://example.com/x']), true)
})

test('a search is recognised from the address for the engines people actually use', () => {
  assert.equal(searchQuery('https://www.google.com/search?q=aster+activity'), 'aster activity')
  assert.equal(searchQuery('https://www.bing.com/search?q=activity'), 'activity')
  assert.equal(searchQuery('https://duckduckgo.com/?q=notes'), 'notes')
  assert.equal(searchQuery('https://www.example.com/search?q=shoes'), 'shoes')
  assert.equal(searchQuery('https://example.com/products'), null)
})
