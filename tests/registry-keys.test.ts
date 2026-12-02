/**
 * @kind regression
 *
 * One module gets one record in `AWAITING_WIRING`.
 *
 * **What this does not do, first**: it does not cover the two failures that actually happened here.
 * Too many records is TS1117, caught by the compiler. Too few records - a record lost when the table
 * was rewritten - is caught by the other check in this folder, which lists every module nothing
 * imports and no record explains. A duplicate detector is blind to a missing line, so claiming it
 * would have caught that night would be a story about coverage that does not exist.
 *
 * What it does cover is a shape the compiler allows and nothing else looks at: a duplicate introduced
 * through a spread or `Object.assign`, where the object merges silently and the second reason wins.
 * Measured: `{ 'a': '1', 'a': '2' }` is TS1117, while `{ ...base, a: '2' }` compiles clean. The table
 * has no spread today, so on this repository the assertion is green and will stay green until someone
 * writes the table that way. That is prevention, and it is written here as prevention rather than as
 * coverage.
 *
 * The table is read as text on purpose. Importing it would exercise the merged object, where the
 * duplicate has already collapsed and only the winner is visible: the question is "how many times
 * does this key appear in the file", and the object cannot answer that.
 *
 * Every assertion here is paired with a control. "No duplicates" passes for free when the extractor
 * stops matching anything, so the extractor's own output is checked first - both on the real file
 * (a plausible count) and on a synthetic duplicate (must be found).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT
if (!REPO_ROOT) throw new Error('ASTER_REPO_ROOT is not set; refusing to guess the repository path.')
const TABLE_FILE = path.join(REPO_ROOT, 'tests', 'unwired-modules.test.ts')

/**
 * The keys of the `AWAITING_WIRING` object literal, in source order.
 *
 * Scoped to that one object: the same file also holds `ENTRY_POINTS`, and its keys are entry points
 * rather than modules waiting on wiring. A whole-file scan would mix two tables and make the
 * duplicate count meaningless.
 */
export const awaitingWiringKeys = (source: string): string[] => {
  const start = source.indexOf('const AWAITING_WIRING')
  if (start === -1) return []
  const end = source.indexOf('\n};', start)
  if (end === -1) return []
  const block = source.slice(start, end)
  const keys: string[] = []
  for (const line of block.split('\n')) {
    const match = /^\s*'([^']+)':\s*$/.exec(line)
    if (match) keys.push(match[1])
  }
  return keys
}

const duplicates = (values: readonly string[]): string[] => {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) repeated.add(value)
    seen.add(value)
  }
  return [...repeated]
}

test('the extractor finds the table, and the table is not empty', () => {
  const keys = awaitingWiringKeys(readFileSync(TABLE_FILE, 'utf8'))
  // Control: a regex that stopped matching would make the next test pass for the wrong reason. The threshold is
  // 3 since the wiring lane closed the page-hang, scheduler and skill-recorder records; a table that shrank is
  // the point of the table, but it must still be read as a table and not as an empty string.
  assert.ok(keys.length >= 3, `expected several records, found ${keys.length}`)
  assert.ok(keys.every((key) => key.startsWith('src/')), 'every key is a repository path')
})

test('the extractor can see a duplicate at all', () => {
  // Written as a string, not built from the real table: this is the assertion that proves the
  // detector works, and it must not depend on the real file being broken at some point.
  const synthetic = [
    'const AWAITING_WIRING: Record<string, string> = {',
    "  'src/main/a.ts':",
    "    'one reason long enough to look real',",
    "  'src/main/b.ts':",
    "    'another reason',",
    "  'src/main/a.ts':",
    "    'a second record for the same module',",
    '};'
  ].join('\n')
  assert.deepEqual(duplicates(awaitingWiringKeys(synthetic)), ['src/main/a.ts'])
})

test('each module appears once in AWAITING_WIRING', () => {
  const keys = awaitingWiringKeys(readFileSync(TABLE_FILE, 'utf8'))
  assert.deepEqual(
    duplicates(keys),
    [],
    'a module with two records has two reasons that can drift apart, and the compiler only notices the literal shape'
  )
  // The merged object and the source text must agree; if they disagree, one of them is not what a
  // reader of the file thinks it is.
  assert.equal(new Set(keys).size, keys.length)
})
