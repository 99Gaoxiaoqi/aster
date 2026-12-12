/**
 * @kind detection
 *
 * One word must not answer three facts. The import preview said "没有可导入的内容" for a profile that is
 * empty, for a profile whose file could not be read, and for one that was still being counted.
 *
 * Noel reproduced it with seven deliberately corrupt `Bookmarks` files: every row claimed there was
 * nothing to import, while main had already collected "the file is not valid JSON" and thrown it away -
 * `countBookmarks` kept the length of a parse and dropped the problems beside it.
 *
 * So this file checks both halves of the contract, because either one alone passes with the bug present:
 *   1. the data layer carries the reason out of main (`countBookmarks` returns problems, not just a count)
 *   2. the panel cannot render "nothing to import" for a row that has a reason (`previewOutcome`)
 * The second one is the card's own negative proof: fill `problems` and the "nothing" sentence must be
 * unreachable, not merely unlikely.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { countBookmarks } from '../src/main/import/preview.js'
import {
  previewBusyLabel,
  previewOutcome,
  unreadableSentence,
  unreadableSentenceEn
} from '../src/renderer/src/copy/import-preview.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8')

const bookmarksFile = (urls: string[]): string =>
  JSON.stringify({
    roots: {
      bookmark_bar: {
        children: urls.map((url, index) => ({ type: 'url', name: `b${index}`, url })),
        type: 'folder'
      }
    }
  })

test('a bookmarks file that exists but cannot be parsed reports why, instead of counting zero', () => {
  // The exact shape Noel's fixture had: a real path, an unreadable file.
  const broken = countBookmarks('{ not json at all')
  assert.equal(broken.count, 0)
  assert.deepEqual(broken.problems, ['the file is not valid JSON'], 'the reason main already knew was dropped here')

  const noRoots = countBookmarks(JSON.stringify({ header: 'something else' }))
  assert.equal(noRoots.count, 0)
  assert.match(noRoots.problems.join(' '), /no "roots" object/)

  // A missing file is a different fact from an unreadable one, and it has nothing to report.
  assert.deepEqual(countBookmarks(null), { count: 0, problems: [] })
})

test('a readable file counts, and its own internal urls are not reported as a failure', () => {
  const result = countBookmarks(bookmarksFile(['https://example.com/a', 'chrome://settings']))
  assert.equal(result.count, 1, 'only the http(s) url is importable')
  // The skipped `chrome://` url is a note about the file's contents, not a reason it could not be read:
  // treating it as a problem would hide a perfectly good profile from the counts.
  assert.deepEqual(result.problems, [], 'a readable file must never be reported as unreadable')
})

test('a profile with a reason is never described as having nothing', () => {
  // The card's negative proof, on the mapping itself: problems in, "nothing" out is impossible.
  const outcomes = [
    previewOutcome(['the file is not valid JSON'], false),
    previewOutcome(['the file is not valid JSON'], true),
    previewOutcome([], false),
    previewOutcome([], true)
  ]
  assert.deepEqual(outcomes, ['unreadable', 'unreadable', 'empty', 'counted'])

  const zh = unreadableSentence(['the file is not valid JSON'])
  const en = unreadableSentenceEn(['the file is not valid JSON'])
  assert.match(zh, /the file is not valid JSON/, 'the reason has to survive into the sentence')
  assert.match(en, /the file is not valid JSON/)
  assert.notEqual(zh, en)
  // No reason, no sentence: an empty string is how the caller knows not to render this branch.
  assert.equal(unreadableSentence([]), '')
  assert.equal(unreadableSentenceEn([]), '')
})

test('the panel asks the mapping instead of deciding the row itself', () => {
  const panel = read('src/renderer/src/import-panel.tsx')
  assert.match(panel, /const outcome = previewOutcome\(previewIssues\[dir\] \?\? \[\], parts\.length > 0\)/, 'the row stopped asking the mapping')
  assert.match(panel, /outcome === 'unreadable'/, 'the unreadable branch is gone, so problems fall back to "nothing"')
  // Reading the data must not be a second copy: the flat list is derived from the per-profile one.
  assert.match(panel, /Object\.entries\(previewIssues\)\.flatMap/, 'the flat list is a second source of truth')
})

test('the preview button says it is working, in both languages', () => {
  assert.equal(previewBusyLabel('zh-CN'), '正在预览…')
  assert.equal(previewBusyLabel('en'), 'Previewing…')
  const panel = read('src/renderer/src/import-panel.tsx')
  // The busy state already existed ('preview'); the button simply never read it.
  assert.match(panel, /busy === 'preview' \? previewBusyLabel\(language\)/, 'the preview button is silent again while counting')
})
