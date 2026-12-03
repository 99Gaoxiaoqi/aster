import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { BookmarkStore } from '../src/main/bookmark-store.js'

/**
 * @kind regression
 *
 * A loader may not rewrite a title it merely suspects. The heuristic cannot distinguish "UTF-8 read
 * as GBK" from a valid title that happens to contain a marker character, and an overwrite is
 * unrecoverable - so the only permitted effect is an advisory `suspectEncoding` flag for the UI.
 */

const scratch = (): string => mkdtempSync(path.join(tmpdir(), 'aster-bookmark-preserve-'))

const row = (title: string, url = 'https://example.test/') => ({ url, title, addedAt: 1_700_000_000_000 })

const writeRows = (file: string, rows: unknown[]): string => {
  const text = JSON.stringify(rows, null, 2) + '\n'
  writeFileSync(file, text)
  return text
}

test('a garbled title is preserved byte for byte and only flagged', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const garbled = '鏂板缓鏂囦欢澶是什么?_百度知道'
    const before = writeRows(file, [row(garbled)])
    const store = new BookmarkStore(file)
    assert.equal(store.list()[0]?.title, garbled)
    assert.equal(store.list()[0]?.suspectEncoding, true)
    assert.equal(readFileSync(file, 'utf8'), before, 'startup must not rewrite the file')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a normal title containing marker characters is never rewritten', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const title = '关于涓浜的讨论'
    const before = writeRows(file, [row(title)])
    const store = new BookmarkStore(file)
    assert.equal(store.list()[0]?.title, title)
    assert.equal(readFileSync(file, 'utf8'), before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a title with replacement characters is preserved, not replaced by its url', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const title = '新增文件夹\ufffd'
    const before = writeRows(file, [row(title)])
    const store = new BookmarkStore(file)
    assert.equal(store.list()[0]?.title, title)
    assert.equal(readFileSync(file, 'utf8'), before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reopening the store is idempotent and never writes by itself', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const garbled = '鏂板缓 at DuckDuckGo'
    const before = writeRows(file, [row(garbled)])
    new BookmarkStore(file)
    new BookmarkStore(file)
    assert.equal(readFileSync(file, 'utf8'), before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a new save keeps the title it was given, even when it looks garbled', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const title = '鏂板缓'
    const store = new BookmarkStore(file)
    assert.equal(store.add('https://new.test/', title)?.title, title)
    assert.equal(JSON.parse(readFileSync(file, 'utf8'))[0].title, title)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('restore keeps addedAt and the original position', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    const store = new BookmarkStore(file)
    store.add('https://a.test/', 'A', 1)
    store.add('https://b.test/', 'B', 2)
    store.add('https://c.test/', 'C', 3)
    // List order is C, B, A. Remove B, then restore it at index 1.
    assert.equal(store.remove('https://b.test/'), true)
    const restored = store.restore({ url: 'https://b.test/', title: 'B', addedAt: 2 }, 1)
    assert.equal(restored?.addedAt, 2)
    assert.deepEqual(store.list().map((entry) => entry.url), [
      'https://c.test/',
      'https://b.test/',
      'https://a.test/'
    ])
    assert.equal(JSON.parse(readFileSync(file, 'utf8'))[1].addedAt, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed restore leaves the list unchanged and returns null', () => {
  const dir = scratch()
  try {
    const file = path.join(dir, 'bookmarks.json')
    let fail = false
    const store = new BookmarkStore(file, () => {
      if (fail) throw new Error('disk full')
    })
    store.add('https://a.test/', 'A', 1)
    fail = true
    assert.equal(store.restore({ url: 'https://b.test/', title: 'B', addedAt: 2 }, 0), null)
    assert.deepEqual(store.list().map((entry) => entry.url), ['https://a.test/'])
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
