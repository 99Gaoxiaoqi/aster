/**
 * Reading another browser's history without touching the file it is using.
 *
 * Chrome and Edge keep `History` open while they run, and on Windows that means a shared lock: opening
 * the file in place fails, and copying it while they write can produce a torn copy. So the shape is fixed
 * regardless of which database library is used later:
 *
 *   copy to a private temporary directory -> read the copy -> delete the copy
 *
 * The three failure branches are separate answers because they need different words in the wizard:
 * the source is missing (not installed, or never used), the source is locked (the other browser is open -
 * the common case, and the reason the user is told to close it), and the copy read failed (the format is
 * not what we know). "Import failed" for all three teaches nothing.
 *
 * Two things this module never does, both deliberate:
 *
 *   It never logs or returns the source path. A history path contains the Windows user name, and a path in
 *   a message is the first half of a credential leak in a bug report.
 *
 *   It never leaves the copy behind, including when reading throws. A copy of somebody's browsing history
 *   sitting in `%TEMP%` is worse than not importing at all.
 *
 * The io is injected: the orchestration is what can be wrong, and it can be tested with a fake that fails
 * on demand.
 */

export interface HistoryRow {
  readonly url: string
  readonly title: string
  /** Chrome stores microseconds since 1601-01-01; the caller converts, not this module. */
  readonly visitTime: number
}

export type HistoryImportResult =
  | { readonly status: 'ok'; readonly rows: HistoryRow[]; readonly copyDeleted: boolean }
  /** Not installed, or a profile that never used it. */
  | { readonly status: 'source-missing' }
  /** Another browser holds it open. The message must not contain the path. */
  | { readonly status: 'source-locked'; readonly code: string }
  /** The copy existed but could not be read as history. */
  | { readonly status: 'read-failed'; readonly detail: string; readonly copyDeleted: boolean }
  /** The copy could not be made at all (disk full, permissions). */
  | { readonly status: 'copy-failed'; readonly code: string }

export interface ImportIo {
  readonly exists: (path: string) => boolean
  /** Throws when the source is locked or unreadable; the thrown value's `code` is reported, not the path. */
  readonly copy: (from: string, to: string) => void
  readonly readRows: (path: string) => HistoryRow[]
  readonly remove: (path: string) => void
}

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : 'unknown'
}

/** Codes that mean "the other browser is holding it", as opposed to "the copy could not be made". */
const LOCK_CODES = new Set(['EBUSY', 'EAGAIN', 'EPERM', 'EACCES', 'ELOCKED'])

/**
 * Copy, read, delete - with the copy removed on every path.
 *
 * `copyPath` is passed in rather than generated here so the caller decides which private directory to use
 * (and so a test can name it). The caller is responsible for that directory being private; this module
 * only guarantees it does not survive the call.
 */
export const importHistory = (source: string, copyPath: string, io: ImportIo): HistoryImportResult => {
  if (!io.exists(source)) return { status: 'source-missing' }

  try {
    io.copy(source, copyPath)
  } catch (error) {
    // A locked source and a full disk are different problems with different advice. Reporting every copy
    // failure as "close the other browser" would send somebody to do something that cannot help.
    const code = codeOf(error)
    if (LOCK_CODES.has(code)) return { status: 'source-locked', code }
    return { status: 'copy-failed', code }
  }

  try {
    const rows = io.readRows(copyPath)
    let copyDeleted = true
    try {
      io.remove(copyPath)
    } catch {
      copyDeleted = false
    }
    return { status: 'ok', rows, copyDeleted }
  } catch (error) {
    let copyDeleted = true
    try {
      io.remove(copyPath)
    } catch {
      copyDeleted = false
    }
    const detail = error instanceof Error ? error.message : String(error)
    return { status: 'read-failed', detail, copyDeleted }
  }
}

/** The sentence the wizard shows for each outcome. Kept here so the four never collapse into one. */
export const describeHistoryResult = (result: HistoryImportResult): string => {
  switch (result.status) {
    case 'ok':
      return `导入了 ${result.rows.length} 条历史记录。`
    case 'source-missing':
      return '没有找到这个浏览器的历史记录。'
    case 'source-locked':
      return '这个浏览器正在使用历史记录文件，先关掉它再试。'
    case 'copy-failed':
      return '复制历史记录失败，可能是磁盘空间不足或没有权限。'
    case 'read-failed':
      return '复制成功但读不出来，历史记录的格式可能已经改变。'
  }
}

/** The calls this module needs from a database handle: prepare one statement, run it, close it. */
export interface SqliteHandle {
  readonly prepare: (sql: string) => { readonly all: () => unknown[] }
  readonly close: () => void
}

/** A constructor for a connection. Injected so the production driver and the test can both be real. */
export interface SqliteDriver {
  readonly open: (path: string) => SqliteHandle
}

/**
 * Chrome's `urls` table, read from the copy.
 *
 * Both Chrome and Edge have kept this table for long enough that the query is stable. Rows arrive as
 * objects whose keys are the aliases below, and anything that is not an object with an http(s) url is
 * skipped rather than guessed at - a malformed row must cost itself, not the import.
 *
 * `last_visit_time` is microseconds since 1601-01-01, which is Chrome's epoch. Those values are around
 * 1.3e16 - past 2^53 - so the column is cast to TEXT in the query: `node:sqlite` refuses to hand back an
 * integer it cannot represent exactly, and the refusal is an exception, which would turn every real profile
 * into "read-failed". Reading the digits as text and converting here makes the precision loss explicit
 * (microsecond precision, which is far below what any surface displays) instead of fatal.
 */
export const readHistoryRows = (db: SqliteHandle): HistoryRow[] => {
  const rows = db
    .prepare(
      'SELECT url AS url, title AS title, CAST(last_visit_time AS TEXT) AS visitTime FROM urls WHERE url IS NOT NULL'
    )
    .all()
  const result: HistoryRow[] = []
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue
    const entry = row as { url?: unknown; title?: unknown; visitTime?: unknown }
    if (typeof entry.url !== 'string' || !/^https?:\/\//i.test(entry.url)) continue
    const visitTime =
      typeof entry.visitTime === 'number'
        ? entry.visitTime
        : typeof entry.visitTime === 'bigint'
          ? Number(entry.visitTime)
          : typeof entry.visitTime === 'string'
            ? Number.parseInt(entry.visitTime, 10)
            : 0
    result.push({
      url: entry.url,
      title: typeof entry.title === 'string' ? entry.title : '',
      visitTime: Number.isFinite(visitTime) ? visitTime : 0
    })
  }
  return result
}

/**
 * The `readRows` step for `importHistory`, backed by the driver the caller supplies.
 *
 * The connection is opened, read and closed inside the call. A handle that outlived the copy would keep the
 * file locked on Windows and defeat the point of deleting it.
 */export const sqliteHistoryReader =
  (driver: SqliteDriver) =>
  (path: string): HistoryRow[] => {
    const db = driver.open(path)
    try {
      return readHistoryRows(db)
    } finally {
      db.close()
    }
  }

/**
 * The driver for the `node:sqlite` module the main process already has.
 *
 * `node:sqlite` is experimental and its typings are not in every `@types/node`, so the module arrives as an
 * unknown shape and is narrowed here once, in one place. Read-only is requested explicitly at open time:
 * this process has no reason to write to a file it is about to delete, and the flag makes that a property
 * of the connection instead of a promise about the code.
 */
export const nodeSqliteDriver = (module: unknown): SqliteDriver => {
  const Constructor = (
    module as {
      DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => {
        prepare: SqliteHandle['prepare']
        close: () => void
      }
    }
  ).DatabaseSync
  return {
    open: (path) => {
      const db = new Constructor(path, { readOnly: true })
      return { prepare: db.prepare.bind(db), close: db.close.bind(db) }
    }
  }
}

