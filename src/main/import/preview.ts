/**
 * What an import would bring, counted and not imported.
 *
 * All reading happens in the worker (`import-worker.ts`), on snapshots, so the number on screen never
 * comes from opening the source browser's live database on the UI thread. Nothing here decrypts a
 * cookie: the preview says how many *sites* have cookies, never their names or values.
 */
import { readFileSync } from 'node:fs'

import type { ImportCategory, ImportPreviewCounts } from '../../shared/import'
import { readArcSidebar } from './arc-sidebar'
import { parseBookmarks } from '../browser-import'
import {
  chromiumTimeToUnixSeconds,
  cookiesDb,
  readCookieTable,
  siteOf,
  type ChromiumCookieRow
} from './cookies'
import { isAppBound } from './chromium-crypto'
import { listSourceExtensions } from './extensions'
import { latestSessionFile, loadSqlite, openSnapshot, type SqliteDatabase } from './snapshot'
import { parseSnss } from './snss'
import type { SourceIo } from './sources'

/** Chrome's `urls` table, capped at the same limit the history import uses. */
export const HISTORY_LIMIT = 5000

/**
 * Bookmarks an import would add: `http(s)` urls survive, everything else is the source's internals.
 *
 * The count comes with the reason it is zero. A missing file is a zero with nothing to say; a file that
 * exists and cannot be parsed is a zero that must be *reported*, because "this profile has no bookmarks"
 * and "this profile's bookmarks could not be read" are two different sentences to the person choosing
 * what to import. Flattening them here is what made the panel answer both with "nothing to import".
 */
export const countBookmarks = (text: string | null): { count: number; problems: string[] } => {
  if (text === null) return { count: 0, problems: [] }
  const parsed = parseBookmarks(text)
  // `readable` is the distinction that matters: a readable file can still have skipped urls (the
  // browser's own internal pages), and those are not the same thing as a file we could not open.
  return { count: parsed.readable ? parsed.bookmarks.length : 0, problems: parsed.readable ? [] : parsed.problems }
}

export interface CookiePreviewCounts {
  /** Sites with at least one importable cookie. */
  sites: number
  /** Importable cookies (unexpired, not app-bound). */
  total: number
  /** Cookies the browser sealed to itself (`v20`), which cannot come over. */
  appBound: number
}

/**
 * Count cookies per site without decrypting: expiry and the `v20` prefix are both readable from the row.
 * Partitioned cookies are counted in `total` but not in `sites`.
 */
export const countCookies = (
  rows: readonly ChromiumCookieRow[],
  nowSeconds = Date.now() / 1000
): CookiePreviewCounts => {
  const hosts = new Set<string>()
  let total = 0
  let appBound = 0
  for (const row of rows) {
    const persistent = Number(row.has_expires) !== 0
    if (persistent && chromiumTimeToUnixSeconds(row.expires_utc) <= nowSeconds) continue
    const encrypted = row.encrypted_value === null ? null : Buffer.from(row.encrypted_value)
    if (encrypted !== null && isAppBound(encrypted)) {
      appBound += 1
      continue
    }
    total += 1
    if (row.top_frame_site_key === '') hosts.add(siteOf(row.host_key))
  }
  return { sites: hosts.size, total, appBound }
}

/** The `urls` rows an import would bring. */
export const countHistory = (db: SqliteDatabase): number => {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM urls WHERE hidden = 0 AND visit_count > 0`).get?.()
  if (typeof row !== 'object' || row === null || !('n' in row)) return 0
  const count = Number(row.n)
  return Number.isFinite(count) ? Math.min(count, HISTORY_LIMIT) : 0
}

/** Open tabs in a session file. */
export const countSessionTabs = (buffer: Buffer): number =>
  parseSnss(buffer).reduce((total, window) => total + window.tabs.length, 0)

/**
 * Count every category for one source profile. A category that cannot be read is absent from `counts`
 * and named in `problems` - a count of zero would tell the person there is nothing there.
 */
export const previewProfile = async (
  sourceRoot: string,
  profileDir: string,
  io: SourceIo,
  makeStaging: () => string,
  removeStaging: (dir: string) => void
): Promise<{ counts: ImportPreviewCounts; problems: string[] }> => {
  const profile = `${sourceRoot}\\${profileDir}`
  const counts: ImportPreviewCounts = {}
  const problems: string[] = []

  const tryCount = (category: ImportCategory, count: () => number | Promise<number>): Promise<void> =>
    Promise.resolve()
      .then(count)
      .then((value) => {
        if (value > 0) counts[category] = value
      })
      .catch((error: unknown) => {
        problems.push(`${category}: ${error instanceof Error ? error.message : String(error)}`)
      })

  const readWithSnapshot = async (source: string, name: string, read: (db: SqliteDatabase) => number) => {
    const sqlite = loadSqlite()
    if (sqlite === null) throw new Error('这个运行环境里没有可用的 SQLite 读取器')
    const db = await openSnapshot(source, staging, name, sqlite)
    try {
      return read(db)
    } finally {
      db.close()
    }
  }

  const staging = makeStaging()
  try {
    // Bookmarks are the one category whose reader can say "found it, cannot read it": its problems
    // join the list the panel renders, and the count stays absent rather than becoming a 0.
    await tryCount('bookmarks', () => {
      const result = countBookmarks(io.readText(`${profile}\Bookmarks`))
      problems.push(...result.problems.map((problem) => `bookmarks: ${problem}`))
      return result.count
    })
    await tryCount('tabs', () => {
      // Arc keeps its open tabs in its sidebar, not in the last session; count those when they exist.
      const arc = readArcSidebar(`${sourceRoot}\\${profileDir}`, profileDir, io)
      const arcTabs =
        arc === null
          ? 0
          : arc.spaces.reduce((total, space) => total + space.pinned.length + space.today.length, 0)
      if (arcTabs > 0) return arcTabs
      const file = latestSessionFile(profile, io.readdir, io.mtime)
      return file === null ? 0 : countSessionTabs(readFileSync(file))
    })
    await tryCount('extensions', () => listSourceExtensions(profile, io).length)

    const cookieSource = cookiesDb(profile, io)
    await tryCount('cookies', async () => {
      if (cookieSource === null) return 0
      return readWithSnapshot(cookieSource, 'Cookies', (db) => {
        const counted = countCookies(readCookieTable(db).rows)
        if (counted.appBound > 0) counts.appBoundCookies = counted.appBound
        return counted.sites
      })
    })

    const historySource = `${profile}\\History`
    await tryCount('history', async () => {
      if (!io.exists(historySource)) return 0
      return readWithSnapshot(historySource, 'History', (db) => countHistory(db))
    })
  } finally {
    removeStaging(staging)
  }
  return { counts, problems }
}
