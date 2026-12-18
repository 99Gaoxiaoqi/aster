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
