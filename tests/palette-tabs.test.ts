/**
 * @kind detection
 *
 * The palette's tab search, which is the ranking half of a feature whose component half cannot be
 * asserted here: what matters is that the tab someone meant is above the tab that merely mentions it,
 * and that the order does not move while they type.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

// A stub translator: it returns the key, with params appended, so an assertion can name the key rather than
// depend on the wording. The real translations live in messages.ts and are checked by the catalog gate.
const t = (key: string, params?: Record<string, string | number>): string =>
  params === undefined ? key : key + ' ' + Object.values(params).join(' ')

import { matchTabs, tabRowLabel } from '../src/renderer/src/palette-tabs.js'

const tab = (id: number, title: string, address = '') => ({ id, title, displayUrl: address, url: address })

const TABS = [
  tab(1, 'Aster — 文档', 'aster.app'),
  tab(2, 'Kaze 的界面截图', 'imgur.com'),
  tab(3, 'docs.example.com', ''),
  tab(4, '', 'index.html')
]

test('an empty query matches nothing, so the palette does not open on a tab list', () => {
  assert.deepEqual(matchTabs('', TABS), [])
  assert.deepEqual(matchTabs('   ', TABS), [])
})

test('the order is: title prefix, address prefix, title substring, address substring', () => {
  const tabs = [
    tab(1, 'the aster story', 'blog.example'),
    tab(2, 'Aster docs', 'aster.app'),
    tab(3, 'other', 'aster.example'),
    tab(4, 'unrelated', 'blog.example/aster')
  ]
  // An address that *begins* with what was typed is a strong signal - someone who pasted half a
  // host is looking for that page - so it outranks a title that merely mentions the word.
  assert.deepEqual(
    matchTabs('aster', tabs).map((entry) => entry.id),
    [2, 3, 1, 4],
    'an exact title prefix did not come first, or the ordering is not the documented one'
  )
})

test('matching ignores case and surrounding whitespace', () => {
  assert.deepEqual(matchTabs('  aStEr  ', TABS).map((entry) => entry.id), [1])
})

test('ties keep the tab strip order, so the list does not reorder between keystrokes', () => {
  const tabs = [tab(5, 'report', ''), tab(6, 'report', ''), tab(7, 'report', '')]
  assert.deepEqual(matchTabs('report', tabs).map((entry) => entry.id), [5, 6, 7])
})

test('the result is capped, and the cap is applied after ranking', () => {
  const tabs = Array.from({ length: 20 }, (_, index) => tab(index, 'notes', ''))
  const hits = matchTabs('notes', tabs, 5)
  assert.equal(hits.length, 5)
  assert.deepEqual(hits.map((entry) => entry.id), [0, 1, 2, 3, 4])
})

test('a tab with no title is still findable by address, and labelled rather than blank', () => {
  const untitled = TABS[3]!
  const hits = matchTabs('index', TABS)
  assert.deepEqual(hits.map((entry) => entry.id), [4], 'an untitled tab was not found by its address')
  assert.equal(tabRowLabel(untitled, t).title, 'palette.untitledTab', 'an untitled tab asks the catalog rather than naming itself in one language')
  assert.equal(tabRowLabel(untitled, t).detail, 'index.html')
})

test('an untitled tab is found by its address, never by the placeholder label', () => {
  // The placeholder is what the row *says*, not what the tab *is*: searching for it would find every
  // untitled tab at once and match nothing anybody typed.
  assert.deepEqual(matchTabs('未命名', TABS), [])
})
