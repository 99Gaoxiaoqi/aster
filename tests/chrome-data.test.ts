/**
 * @kind regression
 *
 * The topbar's page-scoped data has three decisions that used to live inside effects and event handlers.
 * They are pure here so the hook can be wiring only, and so the stale-answer rules can fail without a
 * browser window.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  bookmarkRecordFrom,
  decideBookmarkTitleWrite,
  decideBookmarkToggle,
  isStaleSeq,
  shouldRefetchSuggestions
} from '../src/renderer/src/chrome-data'

test('the star removes only the bookmark that belongs to the current page', () => {
  const here = { url: 'https://example.com/a', title: 'A', addedAt: 10, index: 2 }
  const other = { url: 'https://example.com/b', title: 'B', addedAt: 20, index: 0 }

  assert.equal(decideBookmarkToggle(null, here.url), 'add')
  assert.equal(decideBookmarkToggle(other, here.url), 'add')
  assert.equal(decideBookmarkToggle(here, here.url), 'remove')
})

test('a title edit writes only new, non-empty text', () => {
  const here = { url: 'https://example.com/a', title: 'A', addedAt: 10, index: 2 }
  assert.equal(decideBookmarkTitleWrite(here, here.url, ' A '), 'skip')
  assert.equal(decideBookmarkTitleWrite(here, here.url, '   '), 'skip')
  assert.equal(decideBookmarkTitleWrite(here, here.url, 'A better title'), 'rename')
  assert.equal(decideBookmarkTitleWrite(null, here.url, 'First title'), 'rename')
})

test('bookmark rows become one record, including the position undo needs', () => {
  const rows = [
    { url: 'https://example.com/a', title: 'A', addedAt: 10 },
    { url: 'https://example.com/b', title: 'B', addedAt: 20 }
  ]

  assert.deepEqual(bookmarkRecordFrom(rows, 'https://example.com/b'), {
    url: 'https://example.com/b',
    title: 'B',
    addedAt: 20,
    index: 1
  })
  assert.equal(bookmarkRecordFrom(rows, 'https://example.com/c'), null)
})

test('suggestions refetch for new, worthwhile text only', () => {
  assert.equal(shouldRefetchSuggestions(null, 'github'), true)
  assert.equal(shouldRefetchSuggestions('github', 'github'), false)
  assert.equal(shouldRefetchSuggestions('github', 'gitlab'), true)
  assert.equal(shouldRefetchSuggestions('github', '   '), false)
  assert.equal(shouldRefetchSuggestions('github', 'https://example.com'), false)
})

test('only the current sequence may apply an answer', () => {
  assert.equal(isStaleSeq(3, 4), true)
  assert.equal(isStaleSeq(4, 4), false)
})
