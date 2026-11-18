/**
 * @kind regression
 *
 * Reading back the imported-history file: one bad line costs that line, not the file, and a record whose time
 * cannot be trusted is dropped rather than sorted in by accident.
 *
 * Not covered: the file's location and whether the address bar merges it - both are product decisions owned
 * elsewhere.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeImportedRecords, encodeImportedRecords, type ImportedVisitRecord } from '../src/main/history-import';

const record = (url: string, visitedAt: number): ImportedVisitRecord => ({ url, title: url, visitedAt });

test('a file this app wrote round-trips through both halves', () => {
  const records = [record('https://a.example/', 1), record('https://b.example/', 2)];
  assert.deepEqual(decodeImportedRecords(encodeImportedRecords(records)), records);
});

test('bad lines are dropped without losing the good ones', () => {
  // The file is ours, but it is the kind a person might truncate or hand-edit. Throwing on line 2 of 3,000 would
  // lose the other 2,998.
  const text = [
    JSON.stringify(record('https://a.example/', 1)),
    'not json at all',
    JSON.stringify({ url: 'chrome://settings', title: 'internal', visitedAt: 2 }),
    JSON.stringify({ url: 'https://no-time.example/', title: 'no time' }),
    JSON.stringify({ url: 'https://bad-time.example/', title: 'bad', visitedAt: 'yesterday' }),
    '',
    JSON.stringify(record('https://c.example/', 3))
  ].join('\n');

  assert.deepEqual(
    decodeImportedRecords(text).map((entry) => entry.url),
    ['https://a.example/', 'https://c.example/']
  );
});

test('an empty or truncated file is an empty list, not an exception', () => {
  assert.deepEqual(decodeImportedRecords(''), []);
  assert.deepEqual(decodeImportedRecords('\n\n'), []);
  // A half-written final line is what a crash during the write looks like.
  assert.deepEqual(decodeImportedRecords('{"url":"https://a.example/"'), []);
});
