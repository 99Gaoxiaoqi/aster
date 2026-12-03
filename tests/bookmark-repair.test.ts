import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { BookmarkStore } from '../src/main/bookmark-store.js'
import { parseBookmarks } from '../src/main/browser-import.js'
import { repairGarbledText } from '../src/main/text-repair.js'

/**
 * @kind regression
 *
 * Two silent successes, one each side of the store.
 *
 * A bookmark whose title was UTF-8 read as GBK is repairable exactly, because the mojibake still
 * carries the original bytes. A bookmark write that fails must not return the row: the star must stay
 * hollow and the bar must say so, instead of the library quietly not containing what the UI claimed.
 */

const scratch = (): string => mkdtempSync(path.join(tmpdir(), 'aster-bookmark-repair-'))

const mojibake = (text: string): string => new TextDecoder('gbk').decode(Buffer.from(text, 'utf8'))

test('a UTF-8 title read as GBK is repaired back to the original', () => {
  // Even byte length and no replacement characters: the round trip through GBK is exact.
  const original = '百度知道'
  const garbled = mojibake(original)
  assert.notEqual(garbled, original)
  assert.equal(repairGarbledText(garbled), original)
})

test('a mojibake prefix with a readable suffix is repaired and the suffix kept', () => {
  // The exact shape found in the owner's bookmarks: the corrupted field was concatenated with a
  // normally decoded title.
  assert.equal(repairGarbledText('鏂板缓鏂囦欢澶是什么?_百度知道'), '新建文件是什么?_百度知道')
  assert.equal(repairGarbledText('鏂板缓 at DuckDuckGo'), '新建 at DuckDuckGo')
})

test('ordinary Chinese and already-corrupt text are left alone', () => {
  assert.equal(repairGarbledText('新增文件夹'), null)
  assert.equal(repairGarbledText('Aster bookmarks'), null)
  assert.equal(repairGarbledText('锟斤拷'), null)
})

test('loading a file repairs a recoverable title and writes the repaired file', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const original = '百度知道'
    writeFileSync(file, JSON.stringify([{ url: 'https://example.test/', title: mojibake(original), addedAt: 1 }]))
    const store = new BookmarkStore(file)
    assert.equal(store.list()[0]?.title, original)
    const written = JSON.parse(readFileSync(file, 'utf8')) as Array<{ title: string }>
    assert.equal(written[0]?.title, original)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a title whose bytes were lost is marked instead of shown as mojibake', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const lost = mojibake('新增文件夹')
    assert.match(lost, /\ufffd/, 'this fixture is the lossy kind')
    writeFileSync(file, JSON.stringify([{ url: 'https://example.test/', title: lost, addedAt: 1 }]))
    const store = new BookmarkStore(file)
    const title = store.list()[0]?.title ?? ''
    assert.match(title, /^\[encoding damaged\] https:\/\/example\.test\/$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a fresh import from a UTF-8 Bookmarks file keeps its Chinese title', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const parsed = parseBookmarks(JSON.stringify({
      roots: {
        bookmark_bar: {
          children: [{ type: 'url', name: '新增文件夹', url: 'https://example.test/' }]
        }
      }
    }))
    const store = new BookmarkStore(file)
    for (const bookmark of parsed.bookmarks) store.add(bookmark.url, bookmark.title)
    assert.equal(store.list()[0]?.title, '新增文件夹')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a bookmark whose write fails is not reported as saved', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const store = new BookmarkStore(file, () => {
      throw new Error('disk full')
    })
    assert.equal(store.add('https://example.test/', 'Example'), null)
    assert.deepEqual(store.list(), [], 'a failed write must not leave the row in memory')
    assert.equal(store.remove('https://example.test/'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
