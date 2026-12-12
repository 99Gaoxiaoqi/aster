import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { DownloadItem, Session } from 'electron'

import type { DownloadRecord } from '../src/main/download-store.js'
import { initDownloadRuntime } from '../src/main/downloads/install.js'

/**
 * The listener is the join between Electron's live `DownloadItem` and the durable row. This drives the
 * event by hand so the row, the live handle and the user-cancel distinction are observed together.
 */
class FakeItem {
  readonly filename = 'report.pdf'
  readonly url = 'https://example.test/report.pdf'
  savePath = ''
  cancelled = false
  updated: ((event: unknown, state: string) => void) | null = null
  done: ((event: unknown, state: string) => void) | null = null

  getFilename(): string {
    return this.filename
  }
  getURL(): string {
    return this.url
  }
  getReceivedBytes(): number {
    return 12
  }
  getTotalBytes(): number {
    return 100
  }
  getSavePath(): string {
    return this.savePath
  }
  isPaused(): boolean {
    return false
  }
  setSavePath(value: string): void {
    this.savePath = value
  }
  on(event: string, handler: (event: unknown, state: string) => void): void {
    if (event === 'updated') this.updated = handler
  }
  once(event: string, handler: (event: unknown, state: string) => void): void {
    if (event === 'done') this.done = handler
  }
  cancel(): void {
    this.cancelled = true
  }
}

test('the download listener owns the row, save path and user-cancel distinction', (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'aster-downloads-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const rows = new Map<string, DownloadRecord>()
  const events: unknown[] = []
  let listener: ((event: unknown, item: DownloadItem) => void) | null = null
  let pending: string | null = 'extension-id'

  const runtime = initDownloadRuntime({
    downloads: () => ({
      upsert: (row) => rows.set(row.id, row),
      update: (id, patch) => {
        const current = rows.get(id)
        if (current !== undefined) rows.set(id, { ...current, ...patch })
      }
    }),
    extensionShims: () => ({ downloadsChanged: () => undefined }),
    takePendingDownloadId: () => {
      const id = pending
      pending = null
      return id
    },
    newDownloadId: () => 'generated-id',
    downloadsFolder: () => folder,
    broadcast: (event) => events.push(event)
  })
  const session = {
    on: (event: string, handler: (event: unknown, item: DownloadItem) => void) => {
      if (event === 'will-download') listener = handler
    }
  } as unknown as Session
  runtime.installListener(session)
  const handle = listener as ((event: unknown, item: DownloadItem) => void) | null
  assert.ok(handle !== null, 'the session never received a will-download listener')

  const item = new FakeItem()
  handle({}, item as unknown as DownloadItem)
  const row = rows.get('extension-id')
  assert.ok(row !== undefined, 'the pending id did not name the row')
  assert.equal(row.filename, 'report.pdf')
  assert.equal(row.url, item.url)
  assert.equal(path.basename(item.savePath), 'report.pdf')
  assert.equal(runtime.live('extension-id'), item as unknown as DownloadItem)

  assert.equal(runtime.cancelByUser('extension-id'), true)
  assert.equal(item.cancelled, true)
  assert.ok(item.done !== null, 'the done handler was never attached')
  item.done({}, 'cancelled')
  // The person clicked cancel, so the row says so. It used to say `interrupted`, which the page turns
  // into "retry" - an offer for something they had just chosen to stop.
  assert.equal(rows.get('extension-id')?.state, 'cancelled')
  assert.equal(runtime.live('extension-id'), undefined)
  assert.deepEqual(events, [])
})

test('a cancel nobody asked for is not the person cancelling', (t) => {
  // Electron reports `cancelled` both when the person clicked cancel and when something else stopped
  // the item. Only the first is `cancelled` in the list; the second keeps the state it always had, so
  // adding the new state cannot quietly reclassify every stopped download.
  const folder = mkdtempSync(path.join(tmpdir(), 'aster-downloads-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const rows = new Map<string, DownloadRecord>()
  let listener: ((event: unknown, item: DownloadItem) => void) | null = null

  initDownloadRuntime({
    downloads: () => ({
      upsert: (row) => rows.set(row.id, row),
      update: (id, patch) => {
        const current = rows.get(id)
        if (current !== undefined) rows.set(id, { ...current, ...patch })
      }
    }),
    extensionShims: () => null,
    takePendingDownloadId: () => null,
    newDownloadId: () => 'item-1',
    downloadsFolder: () => folder,
    broadcast: () => undefined
  }).installListener({
    on: (event: string, handler: (event: unknown, item: DownloadItem) => void) => {
      if (event === 'will-download') listener = handler
    }
  } as unknown as Session)

  const handle = listener as ((event: unknown, item: DownloadItem) => void) | null
  assert.ok(handle !== null, 'the session never received a will-download listener')
  const item = new FakeItem()
  handle({}, item as unknown as DownloadItem)
  const done = item.done
  assert.ok(done !== null, 'the done handler was never attached')
  done({}, 'cancelled')
  assert.equal(rows.get('item-1')?.state, 'failed')
})
