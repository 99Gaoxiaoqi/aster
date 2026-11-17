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
import { filterActivity, normaliseFilter } from '../src/main/activity-filter';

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
