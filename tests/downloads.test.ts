/**
 * @kind detection
 *
 * Downloads, one layer below the window.
 *
 * The parts that can be wrong here are all arithmetic and rules: what a state string means, what a
 * percentage is when the server never said how big the file is, and which rows are allowed to exist.
 * None of that needs Electron, and all of it is what makes the page trustworthy - a list that shows
 * "NaN%" or a row with no filename is worse than no list.
 *
 * What this cannot see: whether `will-download` fires, whether the file lands where Electron says it
 * did, and whether `showItemInFolder` opens anything. Those need a real download, and the handoff
 * records that they have not been observed.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DownloadStore,
  MAX_DOWNLOADS,
  formatBytes,
  percentOf,
  sanitizeDownloads,
  stateFor,
  type DownloadRecord
} from '../src/main/download-store.js'
import { DOWNLOADS_CSS, renderDownloadsPage } from '../src/main/downloads-page.js'

const row = (over: Partial<DownloadRecord> = {}): DownloadRecord => ({
  id: 'a',
  filename: 'file.zip',
  url: 'https://example.com/file.zip',
  receivedBytes: 0,
  totalBytes: 0,
  state: 'running',
  path: '',
  startedAt: 1_700_000_000_000,
  ...over
})

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)

test('every state Electron reports maps to one of the four the page renders', () => {
  assert.equal(stateFor('progressing'), 'running')
  assert.equal(stateFor('completed'), 'done')
  assert.equal(stateFor('cancelled'), 'failed')
  assert.equal(stateFor('interrupted'), 'interrupted')
  // A state this build has never heard of must not become a row nothing knows how to draw.
  assert.equal(stateFor('something-new'), 'running')
})

test('a percentage is null, not NaN, when the server never said how big the file is', () => {
  assert.equal(percentOf(row({ receivedBytes: 10, totalBytes: 0 })), null)
  assert.equal(percentOf(row({ receivedBytes: 50, totalBytes: 200 })), 25)
  // Chunked responses can report more received than total; the page must not print 105%.
  assert.equal(percentOf(row({ receivedBytes: 300, totalBytes: 200 })), 100)
  assert.equal(percentOf(row({ receivedBytes: -5, totalBytes: 200 })), 0)
})

test('byte sizes read the way a file manager writes them', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(999), '999 B')
  assert.equal(formatBytes(1024), '1 KB')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(10 * 1024 * 1024), '10 MB')
  assert.equal(formatBytes(-1), '?')
  assert.equal(formatBytes(Number.NaN), '?')
})

test('a row that cannot be rendered is dropped rather than repaired', () => {
  const clean = sanitizeDownloads([
    row({ id: 'ok' }),
    row({ id: '' }),
    row({ filename: '' }),
    row({ url: '' }),
    row({ receivedBytes: Number.NaN }),
    row({ state: 'nonsense' as never }),
    null,
    'not a row'
  ])
  assert.deepEqual(clean.map((entry) => entry.id), ['ok'])
})

test('negative byte counts from a corrupt file are clamped, not shown', () => {
  const [clean] = sanitizeDownloads([row({ receivedBytes: -10, totalBytes: -1 })])
  assert.equal(clean.receivedBytes, 0)
  assert.equal(clean.totalBytes, 0)
})

test('the list is bounded, newest first, and updating keeps the row in place', () => {
  const store = new DownloadStore()
  for (let i = 0; i < MAX_DOWNLOADS + 5; i++) store.upsert(row({ id: 'id-' + i }))

  const list = store.list()
  assert.equal(list.length, MAX_DOWNLOADS)
  assert.equal(list[0].id, 'id-' + (MAX_DOWNLOADS + 4), 'the newest download is first')

  const updated = store.update(list[0].id, { receivedBytes: 42, state: 'done' })
  assert.equal(updated?.receivedBytes, 42)
  assert.equal(store.list()[0].id, list[0].id, 'an update must not reorder the list')

  assert.equal(store.update('missing', { state: 'done' }), undefined)
})

test('a copy is handed out, so a caller cannot change the list behind the store', () => {
  const store = new DownloadStore()
  store.upsert(row())
  const list = store.list() as Array<{ filename: string }>
  list[0].filename = 'changed'
  assert.equal(store.list()[0].filename, 'file.zip')
})

test('the page prints the filename escaped and never the raw url', () => {
  const html = renderDownloadsPage({
    downloads: [row({ filename: '<img onerror=alert(1)>.zip', path: 'C:\\x\\<img>.zip', state: 'done', totalBytes: 2048 })],
    notice: '',
    escape,
    style: DOWNLOADS_CSS
  })

  assert.ok(html.includes('&lt;img onerror=alert(1)&gt;.zip'), 'the filename must be escaped')
  assert.ok(!html.includes('<img onerror'), 'no raw tag from a server-supplied filename')
  assert.ok(html.includes('2 KB'), 'a finished download shows its size')
  assert.ok(html.includes('打开所在文件夹'), 'a finished download offers its folder')
})

test('an empty list says so instead of rendering an empty box', () => {
  const html = renderDownloadsPage({ downloads: [], notice: '', escape, style: DOWNLOADS_CSS })
  assert.ok(html.includes('还没有下载'))
  assert.ok(!html.includes('清空列表'), 'nothing to clear, so no clear button')
})

test('the page css reads only variables the app defines', () => {
  // Every `var(--x)` here has to exist in the shared `:root` block, or the page renders unstyled -
  // which is exactly how the bookmarks page shipped broken earlier today.
  const used = new Set([...DOWNLOADS_CSS.matchAll(/var\((--[a-z-]+)/g)].map((match) => match[1]))
  const known = new Set([
    '--ink',
    '--ink-muted',
    '--ink-faint',
    '--border',
    '--separator',
    '--surface',
    '--danger',
    '--danger-text',
    '--danger-surface'
  ])
  const unknown = [...used].filter((name) => !known.has(name))
  assert.deepEqual(unknown, [], 'these variables are not in the shared token block: ' + unknown.join(', '))
})
