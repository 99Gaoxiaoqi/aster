/**
 * @kind regression
 *
 * The trace store's promises: notes replace as one unit, threads count what
 * points at them, an excluded site leaves nothing behind, and a reopen shows the
 * same data. These are the facts the Activity page renders directly, so a bug
 * here is a wrong sentence on screen rather than a hidden performance problem.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { ACTIVITY_SCHEMA_VERSION, ActivityDb, type NoteInput } from '../src/main/activity-db'

const created: string[] = []
const opened: ActivityDb[] = []
const tracked = (db: ActivityDb): ActivityDb => {
  opened.push(db)
  return db
}
after(() => {
  for (const db of opened.splice(0)) db.close()
  for (const directory of created.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const scratch = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aster-activity-db-'))
  created.push(directory)
  return path.join(directory, 'activity-trace.db')
}

const note = (overrides: Partial<NoteInput> = {}): NoteInput => ({
  model: 'pi/model',
  goal: 'Compare flight options',
  summary: 'Opened three airlines and compared March fares.',
  status: 'ongoing',
  pages: [
    { visitId: 1, url: 'https://airline.example/a', title: 'A fares', at: 100 },
    { visitId: 2, url: 'https://airline.example/b', title: 'B fares', at: 200 }
  ],
  threadId: null,
  startedAt: 100,
  endedAt: 300,
  hosts: ['airline.example'],
  withAgent: false,
  ...overrides
})

const seed = (db: ActivityDb): { session: number; block: number } => {
  const session = db.startSession(100)
  const block = db.addBlock(session, 100)
  db.addVisit({
    sessionId: session,
    blockId: block,
    tabId: 1,
    url: 'https://airline.example/a',
    host: 'airline.example',
    title: 'A fares',
    transition: 'typed',
    actor: 'user',
    parentId: null,
    startedAt: 100
  })
  db.addAction({ visitId: 1, blockId: block, at: 150, kind: 'search', actor: 'user', text: 'march fares' })
  return { session, block }
}

test('visits and actions come back in the block, with the active time they accrued', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  db.updateVisit(1, { activeMs: 5_000, scroll: 40, endedAt: 500 })
  const visits = db.blockVisits(block)
  assert.equal(visits.length, 1)
  assert.equal(visits[0]?.activeMs, 5_000)
  assert.equal(visits[0]?.scroll, 40)
  assert.equal(visits[0]?.host, 'airline.example')
  assert.deepEqual(db.blockActions(block).map((action) => action.kind), ['search'])
})

test('one write-up replaces the previous notes of a block as a unit', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  assert.equal(db.writeNotes(block, [note(), note({ goal: 'Second' })], 1_000), 2)
  assert.equal(db.recentNotes().length, 2)
  assert.equal(db.writeNotes(block, [note({ goal: 'Rewritten' })], 2_000), 1)
  assert.deepEqual(db.recentNotes().map((entry) => entry.goal), ['Rewritten'])
})

test('a thread counts the notes that point at it, and its status can move on', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  const thread = db.addThread({ title: 'March travel', progress: 'Comparing fares', at: 100 })
  db.writeNotes(block, [note({ threadId: thread })], 1_000)
  const stored = db.thread(thread)
  assert.equal(stored?.noteCount, 1)
  assert.equal(stored?.status, 'ongoing')
  db.updateThread(thread, { status: 'done', progress: 'Booked the Tuesday flight', lastActiveAt: 900 })
  const updated = db.thread(thread)
  assert.equal(updated?.status, 'done')
  assert.equal(updated?.progress, 'Booked the Tuesday flight')
  assert.equal(db.threads(['done']).length, 1)
  assert.equal(db.threads(['ongoing']).length, 0)
})

test('an excluded site takes its visits, its actions and the notes that rest on it', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  db.addVisit({
    sessionId: 1,
    blockId: block,
    tabId: 2,
    url: 'https://private.example/secret',
    host: 'private.example',
    title: 'Private',
    transition: 'link',
    actor: 'user',
    parentId: 1,
    startedAt: 200
  })
  db.addAction({ visitId: 2, blockId: block, at: 210, kind: 'copy', actor: 'user', text: 'x' })
  const thread = db.addThread({ title: 'Secret research', progress: '', at: 200 })
  db.writeNotes(
    block,
    [
      note({
        hosts: ['private.example'],
        threadId: thread,
        pages: [{ visitId: 2, url: 'https://private.example/secret', title: '', at: 200 }]
      }),
      note()
    ],
    1_000
  )
  assert.equal(db.forgetSite('private.example'), 1)
  assert.deepEqual(db.blockVisits(block).map((visit) => visit.host), ['airline.example'])
  assert.deepEqual(db.recentNotes().map((entry) => entry.goal), ['Compare flight options'])
  assert.equal(db.thread(thread), undefined, 'a thread whose only note rested on the site goes with it')
})

test('clearing leaves no trace and no notes, and a reopen starts empty', () => {
  const file = scratch()
  const db = tracked(new ActivityDb(file))
  const { block } = seed(db)
  const thread = db.addThread({ title: 'March travel', progress: '', at: 100 })
  db.writeNotes(block, [note({ threadId: thread })], 1_000)
  db.clear()
  assert.equal(db.recentNotes().length, 0)
  assert.equal(db.threads().length, 0)
  assert.equal(db.blockVisits(block).length, 0)
  db.close()
  const reopened = tracked(new ActivityDb(file))
  assert.equal(reopened.recentNotes().length, 0)
  assert.equal(reopened.health().ok, true)
})

test('a block that failed is due only after its retry time, and Try again resets it', () => {
  const db = tracked(new ActivityDb(scratch()))
  const { block } = seed(db)
  db.setBlockState(block, 'failed', { attempts: 1, retryAt: 5_000 })
  assert.equal(db.nextBlockToWrite(3, 4_000), undefined)
  assert.equal(db.nextBlockToWrite(3, 5_000)?.id, block)
  db.retryFailedBlocks()
  assert.equal(db.nextBlockToWrite(3, 0)?.id, block)
})

/** A raw SQLite handle for setting up files the current schema would not write. */
interface RawSqlite {
  exec(sql: string): void
  prepare(sql: string): { run(...parameters: unknown[]): unknown; get(...parameters: unknown[]): unknown; all(...parameters: unknown[]): unknown }
  close(): void
}

const rawSqlite = (): (new (file: string) => RawSqlite) | null => {
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
  if (typeof get !== 'function') return null
  try {
    const module = get('node:sqlite') as { DatabaseSync?: new (file: string) => RawSqlite } | undefined
    return module?.DatabaseSync ?? null
  } catch {
    return null
  }
}

const OLD_SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL);
CREATE TABLE blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  block_id INTEGER NOT NULL,
  tab_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  host TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  transition TEXT NOT NULL,
  actor TEXT NOT NULL,
  parent_id INTEGER,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  active_ms INTEGER NOT NULL DEFAULT 0,
  scroll INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visit_id INTEGER,
  block_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT ''
);
CREATE TABLE threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ongoing',
  progress TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL
);
CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  block_id INTEGER NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  goal TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL,
  pages TEXT NOT NULL DEFAULT '[]',
  thread_id INTEGER,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  hosts TEXT NOT NULL DEFAULT '[]',
  with_agent INTEGER NOT NULL DEFAULT 0
);
`

test('a new file is stamped with the current schema version', () => {
  const db = tracked(new ActivityDb(scratch()))
  assert.equal(ACTIVITY_SCHEMA_VERSION, 2)
  assert.equal(db.meta('schema'), String(ACTIVITY_SCHEMA_VERSION))
  assert.equal(db.health().ok, true)
})

test('an old database upgrades in place, keeps its rows and gains the new column', (t) => {
  const Raw = rawSqlite()
  if (Raw === null) {
    t.skip('node:sqlite is not available in this runtime')
    return
  }
  const file = scratch()
  const old = new Raw(file)
  old.exec(OLD_SCHEMA)
  old.prepare('INSERT INTO sessions (started_at, ended_at) VALUES (?, ?)').run(100, 200)
  old.prepare('INSERT INTO blocks (session_id, started_at, ended_at, state, attempts) VALUES (?, ?, ?, ?, ?)').run(1, 100, 200, 'failed', 1)
  old
    .prepare(
      'INSERT INTO visits (session_id, block_id, tab_id, url, host, title, transition, actor, parent_id, started_at, ended_at, active_ms, scroll) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(1, 1, 1, 'https://old.example/a', 'old.example', 'Old page', 'typed', 'user', null, 100, 200, 42, 7)
  old.close()

  const db = tracked(new ActivityDb(file))
  assert.equal(db.health().ok, true, db.health().reason)
  assert.equal(db.meta('schema'), String(ACTIVITY_SCHEMA_VERSION))
  const visits = db.blockVisits(1)
  assert.equal(visits.length, 1, 'the old visit disappeared during the upgrade')
  assert.equal(visits[0]?.url, 'https://old.example/a')
  assert.equal(visits[0]?.activeMs, 42)
  // The new column exists with its default, so the retry query works on the upgraded row.
  assert.equal(db.nextBlockToWrite(3, 0)?.retryAt, 0)
  db.close()

  const reopened = tracked(new ActivityDb(file))
  assert.equal(reopened.health().ok, true)
  assert.equal(reopened.blockVisits(1).length, 1, 'a second open lost the row')
  assert.equal(reopened.meta('schema'), String(ACTIVITY_SCHEMA_VERSION))
})

test('a database from a newer build is refused and left untouched', (t) => {
  const Raw = rawSqlite()
  if (Raw === null) {
    t.skip('node:sqlite is not available in this runtime')
    return
  }
  const file = scratch()
  const future = new Raw(file)
  future.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta (key, value) VALUES ('schema', '999');")
  future.exec('CREATE TABLE future_data (value TEXT NOT NULL)')
  future.prepare('INSERT INTO future_data (value) VALUES (?)').run('keep me')
  future.close()
  const before = readFileSync(file)

  const db = tracked(new ActivityDb(file))
  assert.equal(db.health().ok, false)
  assert.match(db.health().reason, /999/)
  db.close()

  const check = new Raw(file)
  const row = check.prepare('SELECT value FROM meta WHERE key = ?').get('schema') as { value?: string } | undefined
  const kept = check.prepare('SELECT value FROM future_data').get() as { value?: string } | undefined
  const tables = (check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name?: string }>).map(
    (entry) => entry.name
  )
  check.close()
  assert.equal(row?.value, '999', 'the refused upgrade rewrote the version')
  assert.equal(kept?.value, 'keep me', 'the refused upgrade dropped data')
  assert.deepEqual(tables.sort(), ['future_data', 'meta'], 'the refused upgrade added tables to the newer file')
  assert.equal(readFileSync(file).equals(before), true, 'the refused upgrade changed the file on disk')
})

test('a corrupt file is reported and preserved rather than replaced', () => {
  const file = scratch()
  writeFileSync(file, 'not a sqlite database at all')
  const db = tracked(new ActivityDb(file))
  assert.equal(db.health().ok, false)
  assert.equal(db.health().available, true)
  assert.match(db.health().reason, /无法打开/)
  assert.equal(existsSync(file), true)
  assert.equal(readFileSync(file, 'utf8'), 'not a sqlite database at all')
})
