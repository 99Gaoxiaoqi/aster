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
 * One imported visit, ready to be written to a file of its own.
 *
 * Not a `VisitInput`: `HistoryStore.append()` would stamp `visitedAt` with "now" and re-run its prune on every row,
 * which has two consequences that are worse than losing the timestamp -
 *
 *   the address bar ranks by `visitedAt`, so every imported page would sort as "visited just now" and push the
 *   user's genuinely recent pages down;
 *
 *   the store keeps the newest `MAX_VISITS` (5,000) lines and trims from the head, so appending thousands of
 *   imported rows deletes the user's oldest real history - data loss with no action by the user.
 *
 * So the import path writes these to its own file, where the original timestamp survives and nothing is trimmed
 * against the user's own visits. Merging that file into the address bar is a separate, visible decision.
 */
export interface ImportedVisitRecord {
  readonly url: string
  readonly title: string
  /** Unix milliseconds, from the source browser. Never replaced with the import time. */
  readonly visitedAt: number
}

export const toImportedRecords = (rows: readonly HistoryRow[]): ImportedVisitRecord[] =>
  rows.map((row) => ({ url: row.url, title: row.title, visitedAt: row.visitedAt }))

/** JSONL: one record per line, trailing newline, ready to append as one write. */
export const encodeImportedRecords = (records: readonly ImportedVisitRecord[]): string =>
  records.map((record) => `${JSON.stringify(record)}\n`).join('')

/**
 * Why a line did not become a record. One line is counted once: the first failing check wins, so the three numbers
 * add up to the number of dropped lines and none is counted twice.
 */
export interface ImportedRecordLosses {
  readonly malformedJson: number
  readonly badUrl: number
  readonly badTime: number
}

export interface DecodedImportedRecords {
  readonly records: readonly ImportedVisitRecord[]
  readonly skipped: ImportedRecordLosses
}

/**
 * The other half of the JSONL file: read it back, dropping anything malformed - and saying how much was dropped.
 *
 * A file written by this app should only ever contain valid lines, but this file is also the one a person might
 * hand-edit or truncate, and a reader that throws on line 12 of 3,000 would lose the other 2,999. So each line is
 * decided on its own, the same rule the bookmarks parser follows.
 *
 * `visitedAt` must be a finite number: a record whose time cannot be trusted would sort to the top or the bottom
 * by accident, which is exactly the kind of invisible ordering bug this path exists to avoid.
 *
 * The losses are returned rather than only counted by the caller. "File has 3,000 lines, reader returned 2,998" is a
 * subtraction; a subtraction can tell you that something went missing but never what, and the three causes here need
 * different answers from the person holding the file (fix the JSON / the URL was never a bookmark / the time is junk).
 */
export const decodeImportedRecordsDetailed = (text: string): DecodedImportedRecords => {
  const records: ImportedVisitRecord[] = []
  let malformedJson = 0
  let badUrl = 0
  let badTime = 0
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      malformedJson += 1
      continue
    }
    if (typeof parsed !== 'object' || parsed === null) {
      malformedJson += 1
      continue
    }
    const entry = parsed as { url?: unknown; title?: unknown; visitedAt?: unknown }
    if (typeof entry.url !== 'string' || !/^https?:\/\//i.test(entry.url)) {
      badUrl += 1
      continue
    }
    if (typeof entry.visitedAt !== 'number' || !Number.isFinite(entry.visitedAt)) {
      badTime += 1
      continue
    }
    records.push({
      url: entry.url,
      title: typeof entry.title === 'string' ? entry.title : '',
      visitedAt: entry.visitedAt
    })
  }
  return { records, skipped: { malformedJson, badUrl, badTime } }
}

/** The records alone, for callers that have nowhere to show the losses. */
export const decodeImportedRecords = (text: string): ImportedVisitRecord[] => [
  ...decodeImportedRecordsDetailed(text).records
]

/**
 * What `mergeForHistoryList` returns: sorted entries, plus a marker that says what it is for.
 *
 * Deliberately not an array - see the note inside the function for where the guard actually lives.
 */
export interface DisplayMerge {
  readonly entries: readonly ImportedVisitRecord[]
  readonly forDisplayOnly: true
}

/**
 * Own visits and imported ones in one list for a person to look at, newest first - by time, never by line order.
 *
 * **Not an input for the address bar's ranking.** This collapses each url to its newest visit, so the "visited 8
 * times" that the address bar ranks by would become "visited once" and the ranking would silently degrade to
 * time-only. Frequency needs the raw, undeduplicated array; deduplication belongs only at the last step, where the
 * output is what a person reads. The name says "history list" for that reason.
 *
 * The store's `list()` walks its file backwards, so its order is line order; that only equals time order while
 * every write is newer than the last. An import backfills old visits and breaks that assumption, which is why
 * `append()` cannot be on this path. This merge does not depend on the assumption at all.
 */
export const mergeForHistoryList = (
  own: readonly ImportedVisitRecord[],
  imported: readonly ImportedVisitRecord[],
  limit = 50
): DisplayMerge => {
  const newest = new Map<string, ImportedVisitRecord>()
  for (const record of [...own, ...imported]) {
    const existing = newest.get(record.url)
    if (existing === undefined || record.visitedAt > existing.visitedAt) newest.set(record.url, record)
  }
  const entries = [...newest.values()].sort((a, b) => b.visitedAt - a.visitedAt).slice(0, limit)
  // A wrapper rather than a bare array on purpose: `ImportedVisitRecord` is structurally a `VisitLike`, so a bare
  // array would typecheck as an argument to `rankForAddressBar` - where the already-deduplicated rows would make
  // every url count once and silently delete the "visited most often" tier. A caller who wants a ranking has to
  // write `.entries` (or, better, pass the raw arrays), which is the moment to notice.
  //
  // Do not turn this into an array (or an array-like with `length`/index access). The compile-time guard is that
  // the value is not a `ReadonlyArray`, so `rankForAddressBar` cannot take it. Note where the guard actually
  // lives: it is broken by widening *rank's parameter* (to `Iterable`, `unknown[]`, `any`), not by adding a
  // `[Symbol.iterator]` here - measured: an iterable wrapper still fails to typecheck against `ReadonlyArray`.
  // The `@ts-expect-error` in the test file is what would go red if the parameter were ever widened to `any`.
  return { entries, forDisplayOnly: true }
}

/** One row as the history list draws it: the merge above, plus the store's id when the row came from it. */
export interface HistoryListRow {
  /** Null for a visit that exists only in the imported file: it has no id the live store can delete by. */
  readonly id: string | null
  readonly title: string
  readonly url: string
  readonly visitedAt: number
}

/**
 * The history page's rows: own visits and imported ones, deduplicated and newest first.
 *
 * Two questions are answered here rather than in `index.ts` so both callers (the `aster:history:list` handler
 * and the `aster://history` page) cannot drift apart, and so the rule can be tested without Electron.
 *
 * The query is applied before the merge's limit, not after: filtering a already-truncated list would hide matching
 * imported rows behind newer non-matching own ones. The id lookup is by (url, visitedAt), the same pair the imported
 * file uses for its own deduplication - an imported row that won a url collapses to a row the live store cannot
 * delete, and `id: null` says that rather than handing out an id that would not be found.
 */
export const mergeHistoryRows = (
  own: readonly (ImportedVisitRecord & { id: string })[],
  imported: readonly ImportedVisitRecord[],
  options: { query?: string; limit?: number } = {}
): HistoryListRow[] => {
  const query = options.query?.trim().toLowerCase() ?? ''
  const ownIds = new Map(own.map((record) => [`${record.url}\u0000${record.visitedAt}`, record.id]))
  const matching = imported.filter(
    (record) =>
      query === '' || record.title.toLowerCase().includes(query) || record.url.toLowerCase().includes(query)
  )
  return mergeForHistoryList(own, matching, options.limit ?? 100).entries.map((record) => ({
    id: ownIds.get(`${record.url}\u0000${record.visitedAt}`) ?? null,
    title: record.title,
    url: record.url,
    visitedAt: record.visitedAt
  }))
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

