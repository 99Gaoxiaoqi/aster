/**
 * Activity's trace store: sessions › blocks › visits › actions, and the
 * observer's threads and notes, in one SQLite file.
 *
 * The existing `activity-store.ts` keeps the scannable four-kind log. This file
 * is the deeper trace the observer reads, and it is deliberately a separate
 * database: a migration of the old log must not be able to touch or rewrite a
 * note, and clearing the trace must not have to reason about two schemas in one
 * connection.
 *
 * Failure is a value, not an exception: a runtime without `node:sqlite` leaves
 * every read empty and every write a no-op, and `health()` says why. The Activity
 * page can then say "nothing recorded" only when that is true.
 *
 * Nothing here imports Electron.
 */

import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import type {
  ActionKind,
  ActivityAction,
  ActivityNote,
  ActivityThread,
  ActivityVisit,
  Actor,
  NotePage,
  NoteStatus,
  PendingBlock,
  ThreadStatus,
  Transition
} from '../shared/activity'

interface SqliteStatement {
  run(...parameters: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
  get(...parameters: unknown[]): unknown
  all(...parameters: unknown[]): unknown[]
}

interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}

interface SqliteModule {
  DatabaseSync: new (file: string) => SqliteDatabase
}

let cachedDriver: SqliteModule | null | undefined

/** The runtime's SQLite driver, or null when this build does not have one. */
const driver = (): SqliteModule | null => {
  if (cachedDriver !== undefined) return cachedDriver
  cachedDriver = null
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
  if (typeof get !== 'function') return null
  try {
    const loaded = get('node:sqlite') as SqliteModule | undefined
    if (loaded !== undefined && typeof loaded.DatabaseSync === 'function') cachedDriver = loaded
  } catch {
    cachedDriver = null
  }
  return cachedDriver
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS blocks_time ON blocks (started_at);
CREATE TABLE IF NOT EXISTS visits (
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
CREATE INDEX IF NOT EXISTS visits_time ON visits (started_at);
CREATE INDEX IF NOT EXISTS visits_block ON visits (block_id);
CREATE INDEX IF NOT EXISTS visits_host ON visits (host);
CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visit_id INTEGER,
  block_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS actions_time ON actions (at);
CREATE INDEX IF NOT EXISTS actions_block ON actions (block_id);
CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ongoing',
  progress TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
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
CREATE INDEX IF NOT EXISTS notes_block ON notes (block_id);
CREATE INDEX IF NOT EXISTS notes_time ON notes (started_at);
CREATE INDEX IF NOT EXISTS notes_thread ON notes (thread_id);
`

/**
 * The schema version this build writes. A file without a version is either brand new (SCHEMA made it
 * whole) or one made before versions existed; the old one takes every step since version 1.
 */
export const ACTIVITY_SCHEMA_VERSION = 2

/** One step from `n - 1` to `n`. Steps are idempotent so an unversioned old file upgrades safely. */
type ActivityMigration = (database: SqliteDatabase) => void

const hasColumn = (database: SqliteDatabase, table: string, column: string): boolean => {
  const rows = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: unknown }>
  return rows.some((row) => row.name === column)
}

/**
 * What takes a file made at version `n - 1` to `n`, run after SCHEMA: SCHEMA makes a new file at
 * ACTIVITY_SCHEMA_VERSION whole, but its `IF NOT EXISTS` passes over a table that is already there,
 * so a column added later reaches older files only here (and SCHEMA's indexes name no such column).
 */
const ACTIVITY_MIGRATIONS: Record<number, ActivityMigration> = {
  2: (database) => {
    if (!hasColumn(database, 'blocks', 'retry_at')) {
      database.exec('ALTER TABLE blocks ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0')
    }
  }
}

const hasTables = (database: SqliteDatabase): boolean => {
  const row = database
    .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .get() as { count?: unknown } | undefined
  return Number(row?.count ?? 0) > 0
}

const readMeta = (database: SqliteDatabase, key: string): string => {
  const row = database.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value?: unknown } | undefined
  return typeof row?.value === 'string' ? row.value : ''
}

/** The version the file says it was written with; 0 when it has no meta table or no version yet. */
const storedVersion = (database: SqliteDatabase): number => {
  const meta = database
    .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get() as { count?: unknown } | undefined
  if (Number(meta?.count ?? 0) === 0) return 0
  const stored = Number(readMeta(database, 'schema'))
  return Number.isInteger(stored) && stored > 0 ? stored : 0
}

const writeMeta = (database: SqliteDatabase, key: string, value: string): void => {
  database
    .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value)
}

/**
 * Bring a file up to ACTIVITY_SCHEMA_VERSION, one step at a time, in one transaction.
 *
 * A new file has no version yet and SCHEMA already built it whole, so it starts at the current
 * version. An older file without a version (made before versions existed) starts at 1 and runs the
 * steps since. A file from a newer build is refused rather than written with a schema this build
 * does not understand - its data stays on disk untouched for the build that made it.
 */
const migrate = (database: SqliteDatabase, existed: boolean, stored: number): void => {
  const known = stored > 0
  const from = known ? stored : existed ? 1 : ACTIVITY_SCHEMA_VERSION
  if (from === ACTIVITY_SCHEMA_VERSION) {
    if (!known) writeMeta(database, 'schema', String(ACTIVITY_SCHEMA_VERSION))
    return
  }
  database.exec('BEGIN')
  try {
    for (let next = from + 1; next <= ACTIVITY_SCHEMA_VERSION; next++) {
      ACTIVITY_MIGRATIONS[next]?.(database)
    }
    writeMeta(database, 'schema', String(ACTIVITY_SCHEMA_VERSION))
    database.exec('COMMIT')
  } catch (error) {
    try {
      database.exec('ROLLBACK')
    } catch {
      /* a rollback that cannot run leaves the file as the failed step found it */
    }
    throw error
  }
}

/** How many trace rows one database keeps before the oldest are dropped. */
const MAX_VISITS = 20_000

interface RawVisit {
  id: number
  url: string
  host: string
  title: string
  transition: string
  actor: string
  parent_id: number | null
  started_at: number
  ended_at: number | null
  active_ms: number
  scroll: number
}

interface RawAction {
  id: number
  visit_id: number | null
  at: number
  kind: string
  actor: string
  text: string
}

interface RawNote {
  id: number
  block_id: number
  model: string
  created_at: number
  goal: string
  summary: string
  status: string
  pages: string
  thread_id: number | null
  started_at: number
  ended_at: number
  hosts: string
  with_agent: number
}

interface RawThread {
  id: number
  title: string
  status: string
  progress: string
  created_at: number
  last_active_at: number
  note_count: number
}

interface RawBlock {
  id: number
  session_id: number
  started_at: number
  ended_at: number
  state: string
  attempts: number
  retry_at: number
}

const jsonArray = <T>(text: unknown): T[] => {
  try {
    const parsed: unknown = JSON.parse(String(text))
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

const noteStatus = (value: string): NoteStatus =>
  value === 'ongoing' || value === 'abandoned' ? value : 'done'

const threadStatus = (value: string): ThreadStatus =>
  value === 'done' || value === 'shelved' ? value : 'ongoing'

const toVisit = (row: RawVisit): ActivityVisit => ({
  id: row.id,
  url: row.url,
  host: row.host,
  title: row.title,
  transition: row.transition as Transition,
  actor: row.actor as Actor,
  parentId: row.parent_id,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  activeMs: row.active_ms,
  scroll: row.scroll
})

const toAction = (row: RawAction): ActivityAction => ({
  id: row.id,
  visitId: row.visit_id,
  at: row.at,
  kind: row.kind as ActionKind,
  actor: row.actor as Actor,
  text: row.text
})

const toNote = (row: RawNote): ActivityNote => ({
  id: row.id,
  blockId: row.block_id,
  model: row.model,
  goal: row.goal,
  summary: row.summary,
  status: noteStatus(row.status),
  pages: jsonArray<NotePage>(row.pages),
  threadId: row.thread_id,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  hosts: jsonArray<string>(row.hosts),
  withAgent: row.with_agent === 1,
  createdAt: row.created_at
})

const toThread = (row: RawThread): ActivityThread => ({
  id: row.id,
  title: row.title,
  status: threadStatus(row.status),
  progress: row.progress,
  createdAt: row.created_at,
  lastActiveAt: row.last_active_at,
  noteCount: Number(row.note_count ?? 0)
})

const toBlock = (row: RawBlock): BlockRow => ({
  id: row.id,
  sessionId: row.session_id,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  state: row.state,
  attempts: row.attempts,
  retryAt: row.retry_at
})

export interface BlockRow {
  id: number
  sessionId: number
  startedAt: number
  endedAt: number
  state: string
  attempts: number
  retryAt: number
}

export interface NoteInput {
  model: string
  goal: string
  summary: string
  status: NoteStatus
  pages: NotePage[]
  threadId: number | null
  startedAt: number
  endedAt: number
  hosts: string[]
  withAgent: boolean
}

export interface ActivityDbHealth {
  ok: boolean
  available: boolean
  reason: string
}

export class ActivityDb {
  private database: SqliteDatabase | null = null
  private attempted = false
  private reason = ''
  private readonly statements = new Map<string, SqliteStatement>()

  constructor(private readonly file: string) {}

  /** Why the store cannot read or write, or '' when it can. */
  health(): ActivityDbHealth {
    const database = this.open()
    return { ok: database !== null, available: driver() !== null, reason: this.reason }
  }

  close(): void {
    if (this.database !== null) {
      try {
        this.database.close()
      } catch {
        /* a handle that cannot close is the same broken handle that could not read */
      }
    }
    this.database = null
    this.statements.clear()
    this.attempted = false
  }

  startSession(at: number): number {
    return this.insert('INSERT INTO sessions (started_at, ended_at) VALUES (?, ?)', at, at)
  }

  touchSession(id: number, at: number): void {
    this.run('UPDATE sessions SET ended_at = MAX(ended_at, ?) WHERE id = ?', at, id)
  }

  addBlock(sessionId: number, at: number): number {
    return this.insert(
      'INSERT INTO blocks (session_id, started_at, ended_at) VALUES (?, ?, ?)',
      sessionId,
      at,
      at
    )
  }

  touchBlock(id: number, at: number): void {
    this.run('UPDATE blocks SET ended_at = MAX(ended_at, ?) WHERE id = ?', at, id)
  }

  setBlockState(
    id: number,
    state: string,
    patch: { attempts?: number; retryAt?: number } = {}
  ): void {
    this.run('UPDATE blocks SET state = ? WHERE id = ?', state, id)
    if (patch.attempts !== undefined) {
      this.run('UPDATE blocks SET attempts = ? WHERE id = ?', patch.attempts, id)
    }
    if (patch.retryAt !== undefined) {
      this.run('UPDATE blocks SET retry_at = ? WHERE id = ?', patch.retryAt, id)
    }
  }

  blocksIn(states: readonly string[], limit = 50): BlockRow[] {
    if (states.length === 0) return []
    const marks = states.map(() => '?').join(', ')
    return this.all<RawBlock>(
      `SELECT * FROM blocks WHERE state IN (${marks}) ORDER BY ended_at ASC LIMIT ?`,
      ...states,
      limit
    ).map(toBlock)
  }

  addVisit(input: {
    sessionId: number
    blockId: number
    tabId: number
    url: string
    host: string
    title: string
    transition: Transition
    actor: Actor
    parentId: number | null
    startedAt: number
  }): number {
    return this.insert(
      `INSERT INTO visits (session_id, block_id, tab_id, url, host, title, transition, actor, parent_id, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.sessionId,
      input.blockId,
      input.tabId,
      input.url,
      input.host,
      input.title,
      input.transition,
      input.actor,
      input.parentId,
      input.startedAt
    )
  }

  updateVisit(
    id: number,
    patch: { title?: string; url?: string; endedAt?: number; activeMs?: number; scroll?: number }
  ): void {
    if (patch.title !== undefined) this.run('UPDATE visits SET title = ? WHERE id = ?', patch.title, id)
    if (patch.url !== undefined) this.run('UPDATE visits SET url = ? WHERE id = ?', patch.url, id)
    if (patch.endedAt !== undefined) {
      this.run('UPDATE visits SET ended_at = ? WHERE id = ?', patch.endedAt, id)
    }
    if (patch.activeMs !== undefined) {
      this.run('UPDATE visits SET active_ms = active_ms + ? WHERE id = ?', patch.activeMs, id)
    }
    if (patch.scroll !== undefined) {
      this.run('UPDATE visits SET scroll = MAX(scroll, ?) WHERE id = ?', patch.scroll, id)
    }
  }

  addAction(input: {
    visitId: number | null
    blockId: number
    at: number
    kind: ActionKind
    actor: Actor
    text: string
  }): void {
    this.run(
      'INSERT INTO actions (visit_id, block_id, at, kind, actor, text) VALUES (?, ?, ?, ?, ?, ?)',
      input.visitId,
      input.blockId,
      input.at,
      input.kind,
      input.actor,
      input.text
    )
  }

  blockVisits(blockId: number): ActivityVisit[] {
    return this.all<RawVisit>('SELECT * FROM visits WHERE block_id = ? ORDER BY started_at', blockId).map(toVisit)
  }

  blockActions(blockId: number): ActivityAction[] {
    return this.all<RawAction>('SELECT * FROM actions WHERE block_id = ? ORDER BY at', blockId).map(toAction)
  }

  /** The next block to write up: waiting, or failed and due for another try. */
  nextBlockToWrite(maxAttempts: number, now: number): BlockRow | undefined {
    const row = this.one<RawBlock>(
      `SELECT * FROM blocks WHERE state IN ('queued', 'waiting')
       OR (state = 'failed' AND attempts < ? AND retry_at <= ?)
       ORDER BY ended_at ASC LIMIT 1`,
      maxAttempts,
      now
    )
    return row === undefined ? undefined : toBlock(row)
  }

  countBlocksToWrite(maxAttempts: number): number {
    const row = this.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM blocks WHERE state IN ('queued', 'waiting')
       OR (state = 'failed' AND attempts < ?)`,
      maxAttempts
    )
    return Number(row?.count ?? 0)
  }

  countFailedBlocks(maxAttempts: number): number {
    const row = this.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM blocks WHERE state = 'failed' AND attempts >= ?`,
      maxAttempts
    )
    return Number(row?.count ?? 0)
  }

  retryFailedBlocks(): void {
    this.run("UPDATE blocks SET attempts = 0, retry_at = 0 WHERE state = 'failed'")
  }

  /** Blocks in a range that still need a write-up and contain at least one user page. */
  pendingBlocks(from: number, to: number): BlockRow[] {
    return this.all<RawBlock>(
      `SELECT * FROM blocks b WHERE state != 'done' AND ended_at >= ? AND started_at < ?
       AND EXISTS (SELECT 1 FROM visits v WHERE v.block_id = b.id AND v.actor = 'user')
       ORDER BY started_at DESC`,
      from,
      to
    ).map(toBlock)
  }

  /** Pages a block's pending card shows: one row per URL, most time first. */
  pendingPages(blockId: number): PendingBlock['pages'] {
    const rows = this.all<{ url: string; host: string; title: string; ms: number }>(
      `SELECT url, host, title, SUM(active_ms) AS ms FROM visits
       WHERE block_id = ? AND actor = 'user' GROUP BY url, host, title ORDER BY ms DESC`,
      blockId
    )
    return rows.map((row) => ({
      url: row.url,
      host: row.host,
      title: row.title === '' ? row.url : row.title,
      ms: Number(row.ms)
    }))
  }

  addThread(thread: { title: string; progress: string; at: number }): number {
    return this.insert(
      'INSERT INTO threads (title, status, progress, created_at, last_active_at) VALUES (?, ?, ?, ?, ?)',
      thread.title,
      'ongoing',
      thread.progress,
      thread.at,
      thread.at
    )
  }

  updateThread(
    id: number,
    patch: { title?: string; status?: ThreadStatus; progress?: string; lastActiveAt?: number }
  ): void {
    if (patch.title !== undefined) this.run('UPDATE threads SET title = ? WHERE id = ?', patch.title, id)
    if (patch.status !== undefined) this.run('UPDATE threads SET status = ? WHERE id = ?', patch.status, id)
    if (patch.progress !== undefined) this.run('UPDATE threads SET progress = ? WHERE id = ?', patch.progress, id)
    if (patch.lastActiveAt !== undefined) {
      this.run('UPDATE threads SET last_active_at = MAX(last_active_at, ?) WHERE id = ?', patch.lastActiveAt, id)
    }
  }

  thread(id: number): ActivityThread | undefined {
    const row = this.one<RawThread>(
      `SELECT t.*, (SELECT COUNT(*) FROM notes n WHERE n.thread_id = t.id) AS note_count
       FROM threads t WHERE t.id = ?`,
      id
    )
    return row === undefined ? undefined : toThread(row)
  }

  threads(statuses?: readonly ThreadStatus[], limit = 100): ActivityThread[] {
    const where = statuses === undefined || statuses.length === 0
      ? ''
      : `WHERE t.status IN (${statuses.map(() => '?').join(', ')})`
    return this.all<RawThread>(
      `SELECT t.*, (SELECT COUNT(*) FROM notes n WHERE n.thread_id = t.id) AS note_count
       FROM threads t ${where} ORDER BY t.last_active_at DESC LIMIT ?`,
      ...(statuses ?? []),
      limit
    ).map(toThread)
  }

  /** A block's notes are replaced as one unit: the observer writes all of them or none. */
  writeNotes(blockId: number, notes: readonly NoteInput[], now: number): number {
    const database = this.open()
    if (database === null) return 0
    try {
      database.exec('BEGIN IMMEDIATE')
      database.prepare('DELETE FROM notes WHERE block_id = ?').run(blockId)
      const insert = this.statement(
        database,
        `INSERT INTO notes (block_id, model, created_at, goal, summary, status, pages, thread_id,
           started_at, ended_at, hosts, with_agent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      let written = 0
      for (const note of notes) {
        insert.run(
          blockId,
          note.model,
          now,
          note.goal,
          note.summary,
          note.status,
          JSON.stringify(note.pages),
          note.threadId,
          note.startedAt,
          note.endedAt,
          JSON.stringify(note.hosts),
          note.withAgent ? 1 : 0
        )
        written += 1
      }
      database.exec('COMMIT')
      return written
    } catch (error) {
      try {
        database.exec('ROLLBACK')
      } catch {
        /* the transaction is already gone */
      }
      this.reason = `写入摘要失败：${error instanceof Error ? error.message : String(error)}`
      return 0
    }
  }

  note(id: number): ActivityNote | undefined {
    const row = this.one<RawNote>('SELECT * FROM notes WHERE id = ?', id)
    return row === undefined ? undefined : toNote(row)
  }

  notesBetween(from: number, to: number): ActivityNote[] {
    return this.all<RawNote>(
      'SELECT * FROM notes WHERE started_at >= ? AND started_at < ? ORDER BY started_at DESC',
      from,
      to
    ).map(toNote)
  }

  recentNotes(limit = 100): ActivityNote[] {
    return this.all<RawNote>(
      'SELECT * FROM notes ORDER BY started_at DESC LIMIT ?',
      limit
    ).map(toNote)
  }

  notesOfThread(threadId: number, limit = 100): ActivityNote[] {
    return this.all<RawNote>(
      'SELECT * FROM notes WHERE thread_id = ? ORDER BY started_at DESC LIMIT ?',
      threadId,
      limit
    ).map(toNote)
  }

  oldestActivity(): number | null {
    const row = this.one<{ at: number | null }>('SELECT MIN(started_at) AS at FROM visits')
    return row?.at ?? null
  }

  /** Trace past its retention goes; notes stay, because a note is what the user asked to keep. */
  expire(before: number): void {
    this.run('DELETE FROM actions WHERE at < ? AND block_id IN (SELECT id FROM blocks WHERE state = ?)', before, 'done')
    this.run('DELETE FROM visits WHERE started_at < ? AND block_id IN (SELECT id FROM blocks WHERE state = ?)', before, 'done')
    this.run('DELETE FROM sessions WHERE ended_at < ?', before)
    this.run('DELETE FROM blocks WHERE ended_at < ? AND state = ? AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.block_id = blocks.id)', before, 'done')
  }

  /** Everything recorded on a site goes; notes that rest on it go with it. */
  forgetSite(site: string): number {
    const database = this.open()
    if (database === null) return 0
    const host = site.toLowerCase()
    const like = `%.${host}`
    try {
      database.exec('BEGIN IMMEDIATE')
      const visitRows = database.prepare('SELECT id FROM visits WHERE host = ? OR host LIKE ?').all(site, like)
      // The SQL boundary: this statement selects one integer column, and the shape is fixed here.
      const visitIds = visitRows as Array<{ id: number }>
      for (const row of visitIds) {
        database.prepare('DELETE FROM actions WHERE visit_id = ?').run(row.id)
      }
      database.prepare('DELETE FROM visits WHERE host = ? OR host LIKE ?').run(site, like)
      database.prepare("DELETE FROM notes WHERE hosts LIKE ?").run(`%"${site}"%`)
      // A thread is only ever named from a note. With its last note gone it is a title about a
      // site the user asked to forget, so it goes too.
      database
        .prepare('DELETE FROM threads WHERE NOT EXISTS (SELECT 1 FROM notes WHERE notes.thread_id = threads.id)')
        .run()
      database.exec('COMMIT')
      return visitIds.length
    } catch (error) {
      try {
        database.exec('ROLLBACK')
      } catch {
        /* nothing left to roll back */
      }
      this.reason = `清除站点记录失败：${error instanceof Error ? error.message : String(error)}`
      return 0
    }
  }

  clear(): void {
    const database = this.open()
    if (database === null) return
    try {
      database.exec('BEGIN IMMEDIATE')
      for (const table of ['notes', 'threads', 'actions', 'visits', 'blocks', 'sessions']) {
        database.exec(`DELETE FROM ${table}`)
      }
      database.prepare("DELETE FROM meta WHERE key LIKE 'observer.%'").run()
      database.exec('COMMIT')
    } catch (error) {
      try {
        database.exec('ROLLBACK')
      } catch {
        /* nothing left to roll back */
      }
      this.reason = `清空活动痕迹失败：${error instanceof Error ? error.message : String(error)}`
    }
  }

  meta(key: string): string {
    const row = this.one<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)
    return row?.value ?? ''
  }

  setMeta(key: string, value: string): void {
    this.run(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value
    )
  }

  /** The oldest visits go first once the trace outgrows its cap. Notes are untouched. */
  prune(): void {
    const row = this.one<{ count: number }>('SELECT COUNT(*) AS count FROM visits')
    if (Number(row?.count ?? 0) <= MAX_VISITS) return
    this.run(
      'DELETE FROM visits WHERE id <= (SELECT id FROM visits ORDER BY id DESC LIMIT 1 OFFSET ?)',
      MAX_VISITS
    )
  }

  // ---------------------------------------------------------------- internals

  private open(): SqliteDatabase | null {
    if (this.attempted) return this.database
    this.attempted = true
    const module = driver()
    if (module === null) {
      this.reason = '这个运行时里没有 node:sqlite，活动痕迹暂时不可用'
      return null
    }
    let database: SqliteDatabase | null = null
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      database = new module.DatabaseSync(this.file)
      const existed = hasTables(database)
      const stored = storedVersion(database)
      // Checked before SCHEMA runs, so a newer build's file is not even given tables it did not have.
      if (stored > ACTIVITY_SCHEMA_VERSION) {
        throw new Error(`活动痕迹库版本 ${stored} 比当前程序支持的 ${ACTIVITY_SCHEMA_VERSION} 新，未改动`)
      }
      database.exec(SCHEMA)
      migrate(database, existed, stored)
      database.exec('PRAGMA journal_mode = WAL')
      database.exec('PRAGMA synchronous = NORMAL')
      this.database = database
      return database
    } catch (error) {
      try {
        database?.close()
      } catch {
        /* a handle that cannot close is the same broken handle that could not migrate */
      }
      this.reason = existsSync(this.file)
        ? `活动痕迹库无法打开（${this.file}）：${error instanceof Error ? error.message : String(error)}；文件已保留`
        : `活动痕迹库无法创建（${this.file}）：${error instanceof Error ? error.message : String(error)}`
      return null
    }
  }

  private statement(database: SqliteDatabase, sql: string): SqliteStatement {
    const cached = this.statements.get(sql)
    if (cached !== undefined) return cached
    const prepared = database.prepare(sql)
    this.statements.set(sql, prepared)
    return prepared
  }

  private run(sql: string, ...parameters: unknown[]): void {
    const database = this.open()
    if (database === null) return
    try {
      this.statement(database, sql).run(...parameters)
    } catch (error) {
      this.reason = `活动痕迹写入失败：${error instanceof Error ? error.message : String(error)}`
    }
  }

  private insert(sql: string, ...parameters: unknown[]): number {
    const database = this.open()
    if (database === null) return 0
    try {
      const result = this.statement(database, sql).run(...parameters)
      // `changes` is 1 for every successful insert; callers need the row they just made.
      return Number(result.lastInsertRowid)
    } catch (error) {
      this.reason = `活动痕迹写入失败：${error instanceof Error ? error.message : String(error)}`
      return 0
    }
  }

  /** One row, typed by the caller's own row interface. The cast is the SQL boundary. */
  private one<T>(sql: string, ...parameters: unknown[]): T | undefined {
    const database = this.open()
    if (database === null) return undefined
    try {
      return this.statement(database, sql).get(...parameters) as T | undefined
    } catch (error) {
      this.reason = `活动痕迹读取失败：${error instanceof Error ? error.message : String(error)}`
      return undefined
    }
  }

  /** Every row, typed by the caller's own row interface. The cast is the SQL boundary. */
  private all<T>(sql: string, ...parameters: unknown[]): T[] {
    const database = this.open()
    if (database === null) return []
    try {
      return this.statement(database, sql).all(...parameters) as T[]
    } catch (error) {
      this.reason = `活动痕迹读取失败：${error instanceof Error ? error.message : String(error)}`
      return []
    }
  }
}
