/**
 * @kind detection
 *
 * The address bar's suggestion list. The cases worth testing are the ones where two answers compete: history
 * against the engine, a late answer against a list the user is already reading, and the wrap at the ends of
 * the list.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { buildRows, enterTarget, nextIndex, shouldShowList } from '../src/renderer/src/address-suggest.js'
import { SUGGESTION_LIMIT } from '../src/shared/search-suggest.js'

const site = (url: string, title = ''): { url: string; title: string } => ({ url, title })

test('history comes first, because it is the better answer and it is already here', () => {
  const rows = buildRows([site('https://github.com', 'GitHub')], ['github desktop', 'github cli'])
  assert.deepEqual(
    rows.map((row) => row.text),
    ['GitHub', 'github desktop', 'github cli']
  )
  assert.equal(rows[0]?.kind, 'history')
  assert.equal(rows[1]?.kind, 'search')
})

test('a row with no title reads as its address rather than as a blank line', () => {
  const rows = buildRows([site('https://example.com/a')], [])
  assert.equal(rows[0]?.text, 'https://example.com/a')
})

test('an engine row never displaces a history row', () => {
  // The engine answers late; a late answer must not reorder the list under the cursor.
  const rows = buildRows([site('https://rust-lang.org', 'Rust')], ['rust async', 'rust book'])
  assert.equal(rows[0]?.kind, 'history')
  assert.equal(rows[0]?.value, 'https://rust-lang.org')
})

test('the same string from both sources appears once', () => {
  const rows = buildRows([site('https://rust-lang.org', 'Rust')], ['rust', 'RUST'])
  assert.equal(rows.length, 1, 'two rows that look alike and go elsewhere cannot be told apart until too late')
})

test('the limit is shared across both sources', () => {
  const history = Array.from({ length: 10 }, (_, i) => site(`https://h${i}.example`, `h${i}`))
  const engine = Array.from({ length: 10 }, (_, i) => `e${i}`)
  assert.equal(buildRows(history, engine).length, SUGGESTION_LIMIT)
  assert.equal(buildRows(history, engine, 3).length, 3)
  assert.deepEqual(buildRows(history, engine, 0), [], 'zero rows means zero, not unlimited')
})

test('keys are stable across rebuilds, so the list is not rebuilt under a keystroke', () => {
  const first = buildRows([site('https://a.example', 'A')], ['alpha'])
  const second = buildRows([site('https://a.example', 'A')], ['alpha', 'alphabet'])
  assert.deepEqual(
    first.map((row) => row.key),
    second.slice(0, first.length).map((row) => row.key)
  )
})

test('the highlight wraps at both ends', () => {
  assert.equal(nextIndex(-1, 3, 1), 0, 'first ArrowDown comes from no selection')
  assert.equal(nextIndex(2, 3, 1), 0, 'past the bottom goes to the top')
  assert.equal(nextIndex(0, 3, -1), 2, 'above the top goes to the bottom')
  assert.equal(nextIndex(-1, 3, -1), 2)
})

test('an empty list has no highlight, and never a phantom index', () => {
  assert.equal(nextIndex(-1, 0, 1), -1)
  assert.equal(nextIndex(0, 0, 1), -1)
  assert.equal(nextIndex(5, 0, -1), -1)
})

test('Enter uses the highlighted row, and otherwise the address bar own rule', () => {
  const rows = buildRows([site('https://github.com', 'GitHub')], ['github desktop'])
  assert.equal(enterTarget(rows, 0), 'https://github.com', 'a history row navigates')
  assert.equal(enterTarget(rows, 1), 'github desktop', 'a search row searches')
  assert.equal(enterTarget(rows, -1), null, 'no highlight: normalizeUrl decides, not this file')
  assert.equal(enterTarget(rows, 9), null, 'an index past the end cannot select something')
})

test('a typed address still shows the history row it matches', () => {
  // The engine is not asked about address-like strings - but history is the opposite case: typing `github.co`
  // almost certainly means `github.com`, which the user has visited. Gating the list on the engine's rule
  // removed the most useful row exactly when it was most useful. My first version did that, and this test
  // recorded the mistake; it now records the correction.
  const rows = buildRows([site('https://github.com', 'GitHub')], [])
  assert.equal(shouldShowList('github.co', rows), true)
  assert.equal(shouldShowList('https://github.com', rows), true, 'even a pasted address shows what it matches')
  assert.equal(shouldShowList('', rows), false, 'an empty field has nothing to match')
  assert.equal(shouldShowList('exa', []), false, 'nothing to show is not a dropdown')
})
