/**
 * @kind regression
 *
 * The one-time chrome.storage.sync repair, on real temp folders.
 *
 * The rule that matters: a pre-split extension whose sync folder is missing or empty gets its local
 * database copied atomically; an extension whose sync folder already holds data is never overwritten;
 * an extension installed after the split is never copied; and the marker makes every later call a
 * no-op for ids already examined.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  SYNC_SPLIT_MARKER,
  isEmptyLevelDb,
  splitSyncStorage
} from '../src/main/extensions/sync-storage.js'

const ID_A = 'a'.repeat(32)
const ID_B = 'b'.repeat(32)

const tempStorage = (): string => mkdtempSync(join(tmpdir(), 'aster-sync-'))

const writeDb = (dir: string, files: Record<string, string>): void => {
  mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
}

const localRoot = (storage: string): string => join(storage, 'Local Extension Settings')
const syncRoot = (storage: string): string => join(storage, 'Sync Extension Settings')

test('a pre-split local database is copied into a missing sync folder without LOCK, once', () => {
  const storage = tempStorage()
  try {
    const from = join(localRoot(storage), ID_A)
    writeDb(from, { '000003.log': 'local-data', CURRENT: 'MANIFEST-000001', LOCK: '' })

    assert.deepEqual(splitSyncStorage(storage), [ID_A], 'the missing sync area is backfilled')

    const to = join(syncRoot(storage), ID_A)
    assert.equal(readFileSync(join(to, '000003.log'), 'utf8'), 'local-data')
    assert.equal(readFileSync(join(to, 'CURRENT'), 'utf8'), 'MANIFEST-000001')
    assert.equal(existsSync(join(to, 'LOCK')), false, 'the LevelDB lock is not copied')
    assert.deepEqual(readdirSync(syncRoot(storage)), [ID_A], 'no staging or backup folders are left behind')
    assert.equal(existsSync(join(storage, SYNC_SPLIT_MARKER)), true)

    writeFileSync(join(from, '000003.log'), 'changed-after-split')
    assert.deepEqual(splitSyncStorage(storage), [], 'a marked id is never copied again')
    assert.equal(readFileSync(join(to, '000003.log'), 'utf8'), 'local-data')
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

test('an empty sync LevelDB (content script read) is replaced by the local database', () => {
  const storage = tempStorage()
  try {
    writeDb(join(localRoot(storage), ID_A), { '000003.log': 'real-sync-values' })
    writeDb(join(syncRoot(storage), ID_A), { '000003.log': '', LOCK: '' })

    assert.equal(isEmptyLevelDb(join(syncRoot(storage), ID_A)), true)
    assert.deepEqual(splitSyncStorage(storage), [ID_A])

    const to = join(syncRoot(storage), ID_A)
    assert.equal(readFileSync(join(to, '000003.log'), 'utf8'), 'real-sync-values')
    assert.equal(existsSync(join(to, 'LOCK')), false)
    assert.deepEqual(readdirSync(syncRoot(storage)), [ID_A])
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

test('sync data that already exists is never overwritten and the id is recorded as done', () => {
  const storage = tempStorage()
  try {
    writeDb(join(localRoot(storage), ID_A), { '000003.log': 'older-local' })
    writeDb(join(syncRoot(storage), ID_A), { '000004.ldb': 'newer-sync' })

    assert.deepEqual(splitSyncStorage(storage), [])
    const to = join(syncRoot(storage), ID_A)
    assert.equal(readFileSync(join(to, '000004.ldb'), 'utf8'), 'newer-sync')
    assert.equal(existsSync(join(to, '000003.log')), false)

    // Even if the sync database later disappears, the marker keeps this id from being backfilled.
    rmSync(to, { recursive: true, force: true })
    assert.deepEqual(splitSyncStorage(storage), [])
    assert.equal(existsSync(to), false)
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

test('an empty or missing local database copies nothing and records nothing in sync', () => {
  const storage = tempStorage()
  try {
    writeDb(join(localRoot(storage), ID_A), { '000003.log': '' })
    assert.equal(isEmptyLevelDb(join(localRoot(storage), ID_A)), true)
    assert.equal(isEmptyLevelDb(join(localRoot(storage), ID_B)), false, 'a missing folder is not empty')

    assert.deepEqual(splitSyncStorage(storage), [])
    assert.equal(existsSync(join(syncRoot(storage), ID_A)), false)
    assert.equal(existsSync(syncRoot(storage)) ? readdirSync(syncRoot(storage)).length : 0, 0)
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

test('an extension installed after the split is not copied from local into sync', () => {
  const storage = tempStorage()
  try {
    const splitAt = Date.now() - 10_000
    assert.deepEqual(splitSyncStorage(storage, () => splitAt), [])

    writeDb(join(localRoot(storage), ID_A), { '000003.log': 'post-split-local' })
    assert.deepEqual(splitSyncStorage(storage), [])
    assert.equal(existsSync(join(syncRoot(storage), ID_A)), false)
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

test('a non-empty LevelDB table or WAL is not mistaken for empty', () => {
  const storage = tempStorage()
  try {
    writeDb(join(storage, 'with-ldb'), { '000005.ldb': '' })
    writeDb(join(storage, 'with-wal'), { '000003.log': 'x' })
    writeDb(join(storage, 'only-meta'), { CURRENT: 'MANIFEST-000001', LOCK: '' })
    assert.equal(isEmptyLevelDb(join(storage, 'with-ldb')), false)
    assert.equal(isEmptyLevelDb(join(storage, 'with-wal')), false)
    assert.equal(isEmptyLevelDb(join(storage, 'only-meta')), true)
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

const readSplitMarker = (storage: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(storage, SYNC_SPLIT_MARKER), 'utf8')) as Record<string, unknown>

test('a local database created right after the marker is written is never copied into sync', () => {
  const storage = tempStorage()
  try {
    // The #243 probe created a local LevelDB 11.8ms after the marker's splitAt and it was copied.
    const splitAt = Date.now() - 12
    assert.deepEqual(splitSyncStorage(storage, () => splitAt), [])
    assert.deepEqual(readSplitMarker(storage).census, [], 'no local database existed at the census')

    writeDb(join(localRoot(storage), ID_A), { '000003.log': 'post-split-local' })
    assert.deepEqual(splitSyncStorage(storage), [], 'a database outside the census is never copied')
    assert.equal(existsSync(join(syncRoot(storage), ID_A)), false)
    assert.equal(existsSync(syncRoot(storage)) ? readdirSync(syncRoot(storage)).length : 0, 0)

    const marker = readSplitMarker(storage)
    assert.equal(marker.splitAt, splitAt, 'the marker keeps the census moment')
    assert.deepEqual(marker.census, [], 'later rounds read the recorded census and never rescan')
    assert.deepEqual(marker.done, [ID_A], 'the post-split id is recorded so it is examined once')

    writeDb(join(localRoot(storage), ID_B), { '000003.log': 'also-post-split' })
    assert.deepEqual(splitSyncStorage(storage), [])
    assert.equal(existsSync(join(syncRoot(storage), ID_B)), false)
    assert.equal(existsSync(syncRoot(storage)) ? readdirSync(syncRoot(storage)).length : 0, 0)
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

test('a local database created in real time right after the marker write is never copied', () => {
  const storage = tempStorage()
  try {
    assert.deepEqual(splitSyncStorage(storage), [])
    writeDb(join(localRoot(storage), ID_A), { '000003.log': 'post-split-local' })
    assert.deepEqual(splitSyncStorage(storage), [])
    assert.equal(existsSync(join(syncRoot(storage), ID_A)), false)
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

test('a census database whose birthtime cannot be read is not copied', () => {
  const storage = tempStorage()
  try {
    writeDb(join(localRoot(storage), ID_A), { '000003.log': 'pre-split' })
    assert.deepEqual(splitSyncStorage(storage, Date.now, () => 0), [], 'birthtimeMs = 0 copies nothing')
    assert.equal(existsSync(join(syncRoot(storage), ID_A)), false)

    const storage2 = tempStorage()
    try {
      writeDb(join(localRoot(storage2), ID_A), { '000003.log': 'pre-split' })
      assert.deepEqual(
        splitSyncStorage(storage2, Date.now, () => {
          throw new Error('no birthtime')
        }),
        [],
        'a stat that fails copies nothing'
      )
      assert.equal(existsSync(join(syncRoot(storage2), ID_A)), false)
    } finally {
      rmSync(storage2, { recursive: true, force: true })
    }
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

test('a version-1 marker is honored conservatively: no recensus, no copy, no rewrite', () => {
  const storage = tempStorage()
  try {
    const markerPath = join(storage, SYNC_SPLIT_MARKER)
    const raw = `${JSON.stringify({ version: 1, splitAt: Date.now() - 60_000, done: [ID_B] })}\n`
    writeFileSync(markerPath, raw, 'utf8')
    writeDb(join(localRoot(storage), ID_A), { '000003.log': 'looks-pre-split' })
    writeDb(join(localRoot(storage), ID_B), { '000003.log': 'already-examined' })

    assert.deepEqual(splitSyncStorage(storage), [], 'a v1 marker never copies')
    assert.equal(existsSync(syncRoot(storage)) ? readdirSync(syncRoot(storage)).length : 0, 0)
    assert.equal(readFileSync(markerPath, 'utf8'), raw, 'the v1 marker is not rewritten even though done would change')
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})
