/**
 * The activity store: the same four kinds and the same append / list / clear, kept in SQLite instead of a
 * JSONL file.
 *
 * Three properties are the whole point of this file, and each one is a promise a log has to keep:
 *
 *   Repeatable. Reading the old file twice produces the same rows, not twice the rows. The identity of a
 *   migrated row is its **source line number**, not its content - so two genuinely identical events (the
 *   same page opened twice in the same millisecond) stay two rows, because they happened twice.
 *
 *   Resumable. A migration interrupted anywhere leaves the store exactly as far as the last committed
 *   chunk: no duplicate rows, no lost rows, and the next run continues from there. The progress counter
 *   is written inside the same transaction as the rows it describes, so the two cannot disagree.
 *
 *   Honest. A store that cannot be opened, a file that is not a database, a write that fails, a source
 *   file that changed under a half-finished migration - each of those is a value `health()` returns, not
 *   an exception swallowed into an empty list. "No activity" and "could not read the activity" look
 *   identical in a UI, and only one of them is true.
 *
 * Why `process.getBuiltinModule` rather than `import { DatabaseSync } from 'node:sqlite'` - this is the
 * one decision that is about packaging rather than behaviour:
 *
 *   A static import of `node:sqlite` is a specifier the bundler has to resolve. It is not in this
 *   toolchain's `builtinModules` list (that list is built by the Node running the build, which is older
 *   than the Node inside Electron), so the bundler treats it as a browser-external and silently emits
 *   `module.exports = {}` - a bundle that builds green and throws at runtime. Verified, not guessed:
 *   `require("node:sqlite")` survives only when the build is an SSR/node build, which it is today, and
 *   that is a property of a config file this module does not own.
 *
 *   `process.getBuiltinModule('node:sqlite')` asks the *runtime* for the module and has no import
 *   statement at all, so there is nothing for a bundler to resolve, externalise, or stub out. It returns
 *   `undefined` for a module the runtime does not have, which is also exactly the degradation path: the
 *   app still opens and `health()` says why activity is unavailable.
 *
 * Nothing here imports Electron, so every rule below is testable without a window.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { MAX_ENTRIES, normalizeEntry, type ActivityEntry, type ActivityInput } from './activity-log'

/** Rows per transaction. Small enough to keep one interruption cheap, large enough that 500 rows are 3 ticks. */
const CHUNK_ROWS = 200

/**
 * The slice of `node:sqlite` this module uses.
 *
 * Declared here rather than imported from `@types/node`: the surface is five members, and a local
 * declaration means a change in how the types ship cannot break the build of a module that only needs
 * `exec`, `prepare`, `run`, `get` and `all`.
 */
interface SqliteStatement {
  run(...parameters: unknown[]): { changes: number | bigint }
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

/**
 * The driver, or `null` when this runtime does not have one.
 *
 * Called lazily and cached: a runtime without `node:sqlite` must produce a store that answers `health()`
 * with a reason, not a module that throws while the main process is loading its imports.
 */
let cachedDriver: SqliteModule | null | undefined
const driver = (): SqliteModule | null => {
  if (cachedDriver !== undefined) return cachedDriver
  cachedDriver = null
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
  if (typeof get !== 'function') return cachedDriver
  try {
    const loaded = get('node:sqlite') as SqliteModule | undefined
    if (loaded && typeof loaded.DatabaseSync === 'function') cachedDriver = loaded
  } catch {
    cachedDriver = null
  }
  return cachedDriver
}

export type MigrationState =
  | { readonly state: 'idle' }
  | { readonly state: 'running'; readonly done: number; readonly total: number }
  | { readonly state: 'done'; readonly done: number; readonly total: number; readonly skipped: number }
  | {
      readonly state: 'failed'
      readonly done: number
      readonly total: number
      readonly reason: string
      /** The source line the failure is about, when it is about one line. */
      readonly line?: number
    }

export interface ActivityHealth {
  /** True only when activity can be read and written right now. */
  readonly ok: boolean
  /** False when this runtime has no `node:sqlite`; `reason` then says so. */
  readonly available: boolean
  /** Why `ok` is false. Empty when it is true. */
  readonly reason: string
  /** Rows the store holds now. Counted from the database, never from a counter we maintain. */
  readonly entries: number
  readonly database: { readonly file: string; readonly present: boolean; readonly corrupt: boolean }
  readonly legacy: { readonly file: string; readonly present: boolean; readonly consumed: boolean }
  readonly migration: MigrationState
}

export interface ActivityStoreOptions {
  /** The SQLite file. Created on first write; never created just to be read. */
  readonly database: string
  /** The JSONL file written by `ActivityLog`. Read only, never rewritten or deleted. */
  readonly legacy: string
  readonly clock?: () => number
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS activity (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  source_line INTEGER UNIQUE,
  source_hash TEXT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  detail TEXT,
  ok INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

/**
 * A short fingerprint of one raw source line.
 *
 * Short on purpose: it is compared for equality inside one database, never published, and 64 bits of a
 * sha256 is far past the point where two activity lines collide by accident.
 */
const lineHash = (line: string): string => createHash('sha256').update(line).digest('hex').slice(0, 16)

interface ActivityRow {
  at: number
  kind: string
  label: string
  detail: string | null
  ok: number
}

const toEntry = (row: ActivityRow): ActivityEntry =>
  row.detail === null || row.detail === undefined
    ? { at: row.at, kind: row.kind as ActivityEntry['kind'], label: row.label, ok: row.ok === 1 }
    : { at: row.at, kind: row.kind as ActivityEntry['kind'], label: row.label, detail: row.detail, ok: row.ok === 1 }

/**
 * The JSONL reader, kept byte-for-byte compatible with `ActivityLog.list`'s parse rule: a line that does
 * not describe an event is skipped, never repaired. An entry invented from a half-written line would
 * claim something happened that nobody can trace back to a real event.
 */
const parseLine = (line: string): ActivityEntry | null => {
  try {
    const parsed = JSON.parse(line) as Partial<ActivityEntry>
    if (typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)) return null
    if (typeof parsed.label !== 'string' || parsed.label === '') return null
    if (parsed.kind !== 'tool' && parsed.kind !== 'navigate' && parsed.kind !== 'permission' && parsed.kind !== 'download') return null
    if (typeof parsed.ok !== 'boolean') return null
    return typeof parsed.detail === 'string'
      ? { at: parsed.at, kind: parsed.kind, label: parsed.label, detail: parsed.detail, ok: parsed.ok }
      : { at: parsed.at, kind: parsed.kind, label: parsed.label, ok: parsed.ok }
  } catch {
    return null
  }
}

/**
 * Activity on SQLite, with the JSONL file as a one-time, resumable source.
 *
 * Opening is cheap and lazy: constructing this class touches no file on disk. That matters because the
 * constructor runs on the startup path, and a store that reads a large file there turns "opening the
 * browser" into "waiting for a log".
 */
export class ActivityStore {
  private readonly databaseFile: string
  private readonly legacyFile: string
  private readonly clock: () => number

  private database: SqliteDatabase | null = null
  private attempted = false
  private unavailable: string | null = null
  private corrupt = false
  private runtimeError = ''
  private running: Promise<MigrationState> | null = null
  private state: MigrationState = { state: 'idle' }
  /**
   * Prepared statements, keyed by SQL.
   *
   * Not a micro-optimisation: `prepare` re-parses the statement every time, and the migration calls it
   * once per row. Measured, 200-row chunks: preparing per row held the event loop for 124 ms at a time,
   * which in a browser window is a visible freeze. Same SQL, prepared once, is the difference between a
   * migration you cannot feel and one you can.
   */
  private readonly statements = new Map<string, SqliteStatement>()

  constructor(options: ActivityStoreOptions) {
    this.databaseFile = options.database
    this.legacyFile = options.legacy
    this.clock = options.clock ?? Date.now
  }

  /**
   * Records an event. Returns the stored entry, or `null` when nothing was stored.
   *
   * `null` covers two different outcomes on purpose, and `health()` says which: the input did not
   * describe an event (the only case the JSONL log had), or the store could not write. Neither is
   * reported as success - a caller that ignores this return value still sees `health().ok === false`.
   */
  append(input: ActivityInput): ActivityEntry | null {
    const entry = normalizeEntry(input, this.clock())
    if (!entry) return null
    const database = this.open()
    if (!database) return null
    try {
      this.statement(database, 'INSERT INTO activity (source_line, source_hash, at, kind, label, detail, ok) VALUES (NULL, NULL, ?, ?, ?, ?, ?)')
        .run(entry.at, entry.kind, entry.label, entry.detail ?? null, entry.ok ? 1 : 0)
      this.prune(database)
      return entry
    } catch (error) {
      this.runtimeError = `写入失败：${messageOf(error)}`
      return null
    }
  }

  /**
   * Put entries back after an undo, with their original times.
   *
   * `append()` stamps `now`, which is right for a new event and wrong for a restored one: an undo
   * that rewrites every row to the same minute is not a restore, it is a second record of undoing.
   * Inserts oldest-first so the list comes back in its old order.
   */
  restore(entries: readonly ActivityEntry[]): number {
    if (entries.length === 0) return 0
    const database = this.open()
    if (!database) return 0
    try {
      database.exec('BEGIN IMMEDIATE')
      const insert = this.statement(
        database,
        'INSERT INTO activity (source_line, source_hash, at, kind, label, detail, ok) VALUES (NULL, NULL, ?, ?, ?, ?, ?)'
      )
      for (const entry of [...entries].reverse()) {
        insert.run(entry.at, entry.kind, entry.label, entry.detail ?? null, entry.ok ? 1 : 0)
      }
      database.exec('COMMIT')
    } catch (error) {
      this.runtimeError = `恢复失败：${messageOf(error)}`
      try {
        database.exec('ROLLBACK')
      } catch {
        /* the transaction is already gone; the reason above is what the caller needs */
      }
      return 0
    }
    // Pruning is housekeeping after the commit: a failure here means the log is a little over its cap,
    // not that the restore failed. Reporting it as failure would make the caller clear a snapshot that
    // is already on disk and tell the person their undo did not work.
    try {
      this.prune(database)
    } catch {
      /* the restored rows are committed; the next append prunes again */
    }
    return entries.length
  }

  /** Newest first, which is the order the panel reads them in. Same cap and same default as the JSONL log. */
  list(limit = 200): ActivityEntry[] {
    const capped = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), MAX_ENTRIES) : 200
    const database = this.open()
    if (!database) return []
    try {
      // `seq DESC` rather than `at DESC`: the JSONL log's order was the order events were appended, and a
      // clock that steps backwards must not reorder history.
      const rows = this.statement(database, 'SELECT at, kind, label, detail, ok FROM activity ORDER BY seq DESC LIMIT ?').all(capped) as ActivityRow[]
      return rows.map(toEntry)
    } catch (error) {
      this.runtimeError = `读取失败：${messageOf(error)}`
      return []
    }
  }

  /**
   * Removes every entry, and marks the legacy file as consumed.
   *
   * That second part is not incidental: without it, the next migration would re-import the old file and
   * a "cleared" history would come back. Clearing has to mean cleared.
   */
  clear(): void {
    const database = this.open()
    if (!database) return
    try {
      database.exec('BEGIN IMMEDIATE')
      database.exec('DELETE FROM activity')
      this.setMeta(database, 'legacy.consumed', '1')
      database.exec('COMMIT')
    } catch (error) {
      this.runtimeError = `清空失败：${messageOf(error)}`
      try {
        database.exec('ROLLBACK')
      } catch {
        /* the transaction is already gone; the reason above is what the caller needs */
      }
    }
  }

  /**
   * Drop every row that mentions a site.
   *
   * Exclusion is a promise about the past as well as the future: a page kept in
   * the log after the user excluded the site is still a record of them visiting
   * it. `detail` holds the scrubbed URL and `label` often the title, so both are
   * searched.
   */
  forgetSite(host: string): void {
    const database = this.open()
    if (!database) return
    const site = host.toLowerCase()
    try {
      database
        .prepare('DELETE FROM activity WHERE lower(detail) LIKE ? OR lower(label) LIKE ?')
        .run(`%${site}%`, `%${site}%`)
    } catch (error) {
      this.runtimeError = `清除站点记录失败：${messageOf(error)}`
    }
  }

  /** What the UI needs to tell "nothing happened" from "I could not read what happened". */
  health(): ActivityHealth {
    const loadedDriver = driver() !== null
    const database = this.open()
    let entries = 0
    if (database) {
      try {
        const row = this.statement(database, 'SELECT count(*) AS count FROM activity').get() as { count: number } | undefined
        entries = Number(row?.count ?? 0)
        this.state = this.readState(database)
      } catch (error) {
        this.runtimeError = `检查失败：${messageOf(error)}`
      }
    }
    const reason = this.unavailable ?? this.runtimeError ?? ''
    const present = existsSync(this.databaseFile)
    return {
      ok: database !== null && reason === '',
      available: loadedDriver,
      reason,
      entries,
      database: { file: this.databaseFile, present, corrupt: this.corrupt },
      legacy: {
        file: this.legacyFile,
        present: existsSync(this.legacyFile),
        consumed: database ? this.getMeta(database, 'legacy.consumed') === '1' : false,
      },
      migration: this.state,
    }
  }

  /**
   * Runs the migration in the background, one chunk at a time.
   *
   * Returns as soon as the first chunk is scheduled, so this can be called from the startup path. The
   * promise is for tests and for a caller that wants to wait; production should call `startMigration()`
   * and let `health()` report progress.
   */
  migrate(options: { chunkRows?: number; maxChunks?: number } = {}): Promise<MigrationState> {
    if (this.running) return this.running
    const chunkRows = Math.max(Math.trunc(options.chunkRows ?? CHUNK_ROWS), 1)
    const maxChunks = options.maxChunks === undefined ? Number.POSITIVE_INFINITY : Math.max(Math.trunc(options.maxChunks), 0)
    this.running = this.runMigration(chunkRows, maxChunks).finally(() => {
      this.running = null
    })
    return this.running
  }

  /** Fire and forget: the startup path calls this, and never waits. */
  startMigration(): void {
    void this.migrate().catch(() => {
      /* the failure is in `health()`, which is where a caller can see it */
    })
  }

  close(): void {
    if (!this.database) return
    try {
      this.database.close()
    } catch {
      /* closing a broken handle fails for the same reason it was broken */
    }
    this.database = null
    this.statements.clear()
    this.attempted = false
  }

  // ---------------------------------------------------------------- internals

  private open(): SqliteDatabase | null {
    if (this.attempted) return this.database
    this.attempted = true
    const module = driver()
    if (!module) {
      this.unavailable = '这个运行时里没有 node:sqlite，活动记录暂时不可用'
      return null
    }
    const existed = existsSync(this.databaseFile)
    let database: SqliteDatabase | null = null
    try {
      mkdirSync(dirname(this.databaseFile), { recursive: true })
      database = new module.DatabaseSync(this.databaseFile)
      database.exec(SCHEMA)
      // Two pragmas, and both are about the cost of a commit rather than about the value of the data:
      //
      //   WAL        a reader does not block the writer, so `list()` during a migration never waits on it.
      //   NORMAL     no fsync per commit. The log survives an application crash; an operating-system crash
      //              can lose the last few entries. Measured on this machine that trade is 11 ms -> 0.2 ms
      //              of event-loop block per append, and an activity log is not worth a visible stall on
      //              every navigation.
      database.exec('PRAGMA journal_mode = WAL')
      database.exec('PRAGMA synchronous = NORMAL')
      const check = database.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined
      if (check && check.integrity_check !== undefined && check.integrity_check !== 'ok') {
        this.corrupt = true
        this.unavailable = `活动库损坏（${this.databaseFile}）：${check.integrity_check}；文件已保留，未做任何覆盖`
        database.close()
        return null
      }
      this.database = database
      return database
    } catch (error) {
      // A file that exists but will not open as a database is corrupt; a file that could not be created
      // is a disk or permission problem. Both keep the original file, and both say which happened.
      if (database) {
        try {
          database.close()
        } catch {
          /* the handle is already unusable, which is why we are here */
        }
      }
      if (existed) {
        this.corrupt = true
        this.unavailable = `活动库无法作为数据库打开（${this.databaseFile}）：${messageOf(error)}；文件已保留，未做任何覆盖`
      } else {
        this.unavailable = `活动库无法创建（${this.databaseFile}）：${messageOf(error)}`
      }
      return null
    }
  }

  private prune(database: SqliteDatabase): void {
    const row = this.statement(database, 'SELECT count(*) AS count FROM activity').get() as { count: number } | undefined
    if (Number(row?.count ?? 0) <= MAX_ENTRIES) return
    this.statement(database, 'DELETE FROM activity WHERE seq < (SELECT seq FROM activity ORDER BY seq DESC LIMIT 1 OFFSET ?)').run(MAX_ENTRIES - 1)
  }

  /** One parse per statement per connection; see the note on `statements`. */
  private statement(database: SqliteDatabase, sql: string): SqliteStatement {
    const cached = this.statements.get(sql)
    if (cached) return cached
    const prepared = database.prepare(sql)
    this.statements.set(sql, prepared)
    return prepared
  }

  private getMeta(database: SqliteDatabase, key: string): string | null {
    const row = this.statement(database, 'SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
    return row ? row.value : null
  }

  private setMeta(database: SqliteDatabase, key: string, value: string): void {
    this.statement(database, 'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  private readState(database: SqliteDatabase): MigrationState {
    const state = this.getMeta(database, 'migration.state')
    const done = Number(this.getMeta(database, 'migration.done') ?? 0)
    const total = Number(this.getMeta(database, 'migration.total') ?? 0)
    if (state === 'running') return { state: 'running', done, total }
    if (state === 'done') return { state: 'done', done, total, skipped: Number(this.getMeta(database, 'migration.skipped') ?? 0) }
    if (state === 'failed') {
      const line = this.getMeta(database, 'migration.line')
      const reason = this.getMeta(database, 'migration.reason') ?? '迁移失败'
      return line === null ? { state: 'failed', done, total, reason } : { state: 'failed', done, total, reason, line: Number(line) }
    }
    return { state: 'idle' }
  }

  private fail(database: SqliteDatabase, reason: string, line?: number): MigrationState {
    this.setMeta(database, 'migration.state', 'failed')
    this.setMeta(database, 'migration.reason', reason)
    if (line !== undefined) this.setMeta(database, 'migration.line', String(line))
    const state = this.readState(database)
    this.state = state
    return state
  }

  private async runMigration(chunkRows: number, maxChunks: number): Promise<MigrationState> {
    const database = this.open()
    if (!database) return this.state

    if (this.getMeta(database, 'legacy.consumed') === '1') {
      this.state = { state: 'done', done: 0, total: 0, skipped: 0 }
      return this.state
    }
    if (!existsSync(this.legacyFile)) {
      this.setMeta(database, 'migration.state', 'done')
      this.state = { state: 'done', done: 0, total: 0, skipped: 0 }
      return this.state
    }

    let lines: string[]
    let fingerprint: string
    try {
      const text = readFileSync(this.legacyFile, 'utf8')
      // Split without dropping empty lines: a line number has to mean the same thing on the next run, so
      // the ordinal comes from the file's text, not from the subset that happened to parse.
      lines = text.split('\n')
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
      fingerprint = createHash('sha256').update(text).digest('hex').slice(0, 16)
    } catch (error) {
      return this.fail(database, `读不了老活动文件（${this.legacyFile}）：${messageOf(error)}`)
    }

    const storedFingerprint = this.getMeta(database, 'legacy.fingerprint')
    if (storedFingerprint !== null && storedFingerprint !== fingerprint) {
      // The half-finished rows were numbered against a different file. Continuing would line them up
      // against the wrong lines, so this stops and says so instead of guessing.
      return this.fail(
        database,
        `老活动文件在迁移过程中变了（指纹 ${storedFingerprint} → ${fingerprint}），已停止；已迁的行保持原样`,
      )
    }
    this.setMeta(database, 'legacy.fingerprint', fingerprint)
    this.setMeta(database, 'migration.total', String(lines.length))
    this.setMeta(database, 'migration.state', 'running')

    const total = lines.length
    let done = Number(this.getMeta(database, 'migration.done') ?? 0)
    let skipped = Number(this.getMeta(database, 'migration.skipped') ?? 0)
    let chunks = 0

    while (done < total) {
      if (chunks >= maxChunks) {
        this.state = { state: 'running', done, total }
        return this.state
      }
      const end = Math.min(done + chunkRows, total)
      try {
        database.exec('BEGIN IMMEDIATE')
        for (let index = done; index < end; index += 1) {
          const line = lines[index]
          // `noUncheckedIndexedAccess`: an index past the array is a counting bug, not an empty line.
          if (line === undefined) {
            skipped += 1
            continue
          }
          if (line.trim() === '') {
            skipped += 1
            continue
          }
          const entry = parseLine(line)
          if (!entry) {
            skipped += 1
            continue
          }
          const hash = lineHash(line)
          const existing = this.statement(database, 'SELECT source_hash FROM activity WHERE source_line = ?').get(index + 1) as
            | { source_hash: string | null }
            | undefined
          if (existing) {
            if (existing.source_hash !== hash) {
              database.exec('ROLLBACK')
              return this.fail(
                database,
                `第 ${index + 1} 行的内容和库里已有的不一致（同一个行号，不同内容），已停止；库里这一行没有被覆盖`,
                index + 1,
              )
            }
            skipped += 1
            continue
          }
          this.statement(database, 'INSERT INTO activity (source_line, source_hash, at, kind, label, detail, ok) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            index + 1,
            hash,
            entry.at,
            entry.kind,
            entry.label,
            entry.detail ?? null,
            entry.ok ? 1 : 0,
          )
        }
        // Progress and the rows it describes commit together: an interrupted run can be one chunk behind
        // the truth, never ahead of it.
        done = end
        this.setMeta(database, 'migration.done', String(done))
        this.setMeta(database, 'migration.skipped', String(skipped))
        database.exec('COMMIT')
      } catch (error) {
        try {
          database.exec('ROLLBACK')
        } catch {
          /* nothing left to roll back */
        }
        return this.fail(database, `迁移第 ${done + 1}-${end} 行时失败：${messageOf(error)}`, done + 1)
      }
      this.state = { state: 'running', done, total }
      chunks += 1
      if (done < total) await new Promise<void>((resolve) => setImmediate(resolve))
    }

    this.prune(database)
    this.setMeta(database, 'migration.state', 'done')
    this.state = { state: 'done', done, total, skipped }
    return this.state
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
