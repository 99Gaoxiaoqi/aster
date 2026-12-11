import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { combine, loadImportedHistory, appendImportedHistory } from '../src/main/imported-history-store.js'

const record = (url: string, visitedAt: number, title = '') => ({ url, title, visitedAt })

/**
 * A directory this test owns, removed when the test ends.
 *
 * `mkdtempSync` with no cleanup leaves the directory behind for the next run: the suite reports the
 * leftovers at the end, which is how this file was found. Registering the removal with the test means it
 * happens on failure too, not only on the path that returns.
 */
const tempDir = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ihs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('the same visit twice is one visit', () => {
  const once = combine([], [record('https://a.test/', 1)])
  assert.equal(once.added, 1)
  const twice = combine(once.records, [record('https://a.test/', 1)])
  assert.equal(twice.added, 0)
  assert.equal(twice.skipped, 1)
  assert.equal(twice.records.length, 1)
})

test('two visits to one url at different times are two visits, because the address bar ranks by how often', () => {
  const merged = combine([record('https://a.test/', 1)], [record('https://a.test/', 2)])
  assert.equal(merged.added, 1)
  assert.equal(merged.records.length, 2)
})

test('a missing file is nothing there, not a problem', (t) => {
  const dir = tempDir(t)
  const loaded = loadImportedHistory(join(dir, 'nope.jsonl'))
  assert.deepEqual(loaded.records, [])
  assert.deepEqual(loaded.problems, [])
})

test('a half-broken file keeps its good lines and says how many were dropped', (t) => {
  const dir = tempDir(t)
  const path = join(dir, 'history-imported.jsonl')
  writeFileSync(path, [JSON.stringify(record('https://a.test/', 1)), 'not json at all', ''].join('\n'), 'utf8')
  const loaded = loadImportedHistory(path)
  assert.equal(loaded.records.length, 1)
  assert.equal(loaded.problems.length, 1)
  assert.match(loaded.problems[0], /1 行读不出来/)
})

test('appending twice does not double the visits, and the file stays readable', (t) => {
  const dir = tempDir(t)
  const path = join(dir, 'history-imported.jsonl')
  const first = appendImportedHistory(path, [record('https://a.test/', 1), record('https://b.test/', 2)])
  assert.equal(first.added, 2)
  const second = appendImportedHistory(path, [record('https://a.test/', 1), record('https://c.test/', 3)])
  assert.equal(second.added, 1)
  assert.equal(second.skipped, 1)
  assert.equal(loadImportedHistory(path).records.length, 3)
  assert.ok(existsSync(path))
})

test('a damaged file is reported even on a run that appends nothing new', (t) => {
  const dir = tempDir(t)
  const path = join(dir, 'history-imported.jsonl')
  writeFileSync(path, 'garbage\n', 'utf8')
  const result = appendImportedHistory(path, [])
  assert.equal(result.added, 0)
  assert.equal(result.problems.length, 1)
})

test('the write is a whole file, not an append: no partial line can survive a crash', (t) => {
  const dir = tempDir(t)
  const path = join(dir, 'history-imported.jsonl')
  appendImportedHistory(path, [record('https://a.test/', 1)])
  const text = readFileSync(path, 'utf8')
  assert.ok(text.endsWith('\n'), 'every line ends with a newline')
  assert.equal(text.split('\n').filter((line) => line !== '').length, 1)
})
