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
  /**
   * When the page was last visited, as Unix milliseconds.
   *
   * Chrome stores microseconds since 1601-01-01, which is around 1.33e16 today - past `Number.MAX_SAFE_INTEGER`,
   * so the raw column cannot even be read as a JavaScript number: `node:sqlite` throws rather than round, and
   * the throw would turn every real profile into "read-failed". The conversion therefore happens at the
   * database boundary, where the exact BigInt still exists (see `CHROME_EPOCH_OFFSET_MS`).
   */
  readonly visitedAt: number
}

/** 1601-01-01 to 1970-01-01, in milliseconds: the offset between Chrome's epoch and Unix time. */
export const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000

/**
 * A Chrome timestamp - microseconds since 1601 - as Unix milliseconds.
 *
 * Accepts the three shapes a driver may hand back: BigInt (exact, preferred), a decimal string (what a
 * `CAST(... AS TEXT)` fallback produces) and a number (already lossy, but still worth converting). Anything
 * else is 0, which the caller can treat as "unknown" rather than as 1601.
 */
export const toUnixMs = (value: unknown): number => {
  if (typeof value === 'bigint') return Number(value / 1000n) - CHROME_EPOCH_OFFSET_MS
  if (typeof value === 'string' && /^\d+$/.test(value)) return toUnixMs(BigInt(value))
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(value / 1000) - CHROME_EPOCH_OFFSET_MS
  }
  return 0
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

/**
 * What `importHistoryToTemp` needs from the filesystem: create a private directory, work out the copy's path
 * inside it, copy, read, and delete the directory.
 *
 * Injected because the sequence - not the syscalls - is what carries the privacy promise, and the sequence can be
 * tested with a fake that fails on demand.
 */
export interface TempDeps {
  readonly makeTempDir: () => string
  readonly copyPath: (directory: string) => string
  readonly copy: (from: string, to: string) => void
  readonly readRows: (path: string) => HistoryRow[]
  readonly removeDir: (directory: string) => void
}

/**
 * `importHistory`, with the private directory created and removed around it.
 *
 * The reason this exists rather than letting each caller write the four steps: "delete the copy" is the one step
 * that gets forgotten when it is a line in somebody else's handler, and a forgotten copy is somebody's browsing
 * history sitting in `%TEMP%` after the import. Here the directory is removed on every path - success, locked
 * source, and read failure - and a caller cannot get the reading without the removal.
 *
 * A directory that cannot be created is reported as `copy-failed`, which is the same advice as a full disk.
 */
export const importHistoryToTemp = (source: string, deps: TempDeps): HistoryImportResult => {
  let directory: string
  try {
    directory = deps.makeTempDir()
  } catch (error) {
    return { status: 'copy-failed', code: codeOf(error) }
  }

  try {
    return importHistory(source, deps.copyPath(directory), {
      exists: () => true,
      copy: deps.copy,
      readRows: deps.readRows,
      remove: () => undefined
    })
  } finally {
    // Removing the whole directory covers the copy and any `-wal` / `-shm` neighbours SQLite may have made next
    // to it while it was open, which deleting one file would leave behind.
    try {
      deps.removeDir(directory)
    } catch {
      // Nothing useful can be said to the user here without naming the directory, and a path is exactly what this
      // module refuses to put in messages. The failure to clean up is the caller's to log without the path.
    }
  }
}

/**
 * The shape the history store's `append()` accepts today: a title and a url, nothing more.
 *
 * There is deliberately no timestamp here, because `append()` does not accept one: it stamps `visitedAt`
 * itself and hard-codes `kind: 'visit'`. Passing an imported row straight to `append()` therefore writes it
 * with "now" as its visit time, which for an import is the one thing that must not happen - every imported
 * page would appear to have been visited today, and the list would order itself around that lie.
 *
 * So this function exists to make the loss visible at the call site rather than silent: whoever wires it must
 * choose between accepting "imported just now" (and saying so in the UI) and asking the store for a method
 * that takes a timestamp. It is not called anywhere yet, on purpose.
 */
export interface VisitInputShape {
  readonly title: string
  readonly url: string
}

export const toVisitInputs = (rows: readonly HistoryRow[]): VisitInputShape[] =>
  rows.map((row) => ({ title: row.title, url: row.url }))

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
  readonly prepare: (sql: string) => SqliteStatement
  readonly close: () => void
}

export interface SqliteStatement {
  readonly all: () => unknown[]
  /**
   * The switch that makes large integers arrive as BigInt instead of throwing.
   *
   * Optional because `node:sqlite` is experimental and this method may be renamed or removed in a later
   * runtime - not because our runtimes lack it (Node 22.23.1 and the Electron 45 / Node 24 build both have
   * it). When it is gone the query's `CAST(... AS TEXT)` still delivers the digits, which `toUnixMs` accepts.
   */
  readonly setReadBigInts?: (enabled: boolean) => void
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
 * `last_visit_time` is microseconds since 1601-01-01, around 1.3e16 today - past 2^53. Reading that column
 * as a JavaScript number is not merely imprecise: `node:sqlite` throws, and the throw would turn every real
 * profile into "read-failed". Two defences, in order of preference:
 *
 *   `setReadBigInts(true)` when the driver has it, so the exact value arrives as BigInt;
 *   `CAST(... AS TEXT)` when it does not, so the digits arrive as a string.
 *
 * Either way the conversion to Unix milliseconds happens in `toUnixMs`, at the boundary.
 */
export const readHistoryRows = (db: SqliteHandle): HistoryRow[] => {
  const statement = db.prepare(
    'SELECT url AS url, title AS title, CAST(last_visit_time AS TEXT) AS visitTime FROM urls WHERE url IS NOT NULL'
  )
  // Harmless when the column is already TEXT; it is what makes the *other* integer columns exact.
  statement.setReadBigInts?.(true)
  const rows = statement.all()
  const result: HistoryRow[] = []
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue
    const entry = row as { url?: unknown; title?: unknown; visitTime?: unknown }
    if (typeof entry.url !== 'string' || !/^https?:\/\//i.test(entry.url)) continue
    result.push({
      url: entry.url,
      title: typeof entry.title === 'string' ? entry.title : '',
      visitedAt: toUnixMs(entry.visitTime)
    })
  }
  return result
}

/**
 * The `readRows` step for `importHistory`, backed by the driver the caller supplies.
 *
 * The connection is opened, read and closed inside the call. A handle that outlived the copy would keep the
 * file locked on Windows and defeat the point of deleting it.
 */
export const sqliteHistoryReader =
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
      return {
        prepare: (sql) => {
          const statement = db.prepare(sql)
          // Bound together with the statement so a caller cannot get one without the other: the BigInt switch
          // is what keeps a Chrome-sized timestamp from throwing, and forgetting it is invisible until real data.
          const all = statement.all.bind(statement)
          const setReadBigInts = statement.setReadBigInts?.bind(statement)
          return setReadBigInts === undefined ? { all } : { all, setReadBigInts }
        },
        close: db.close.bind(db)
      }
    }
  }
}

/**
 * The production driver: the `node:sqlite` module belonging to the running Electron process.
 *
 * `process.getBuiltinModule` rather than `import`: as measured on this machine's Electron, a static or dynamic
 * import of `node:sqlite` is rewritten by the bundler into a stub, so the module that exists at runtime is not
 * the module the source named. This returns `undefined` when the process does not offer it, and the caller
 * reports "history import unavailable" instead of crashing at start-up.
 */
export const builtinSqliteDriver = (): SqliteDriver | undefined => {
  const get = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
  if (typeof get !== 'function') return undefined
  const module = get.call(process, 'node:sqlite')
  if (module === undefined || module === null) return undefined
  return nodeSqliteDriver(module)
}

