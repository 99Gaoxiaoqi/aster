/**
 * Reading another browser's SQLite databases while it may be running.
 *
 * Chromium opens its databases in exclusive mode, so a second reader can fail or, worse, see a torn
 * snapshot. The importer therefore works on a copy:
 *
 *   - SQLite's backup API when it works: it includes what is still in the WAL, and it is the only copy
 *     that is consistent by construction;
 *   - otherwise the files themselves (`-wal`, `-shm`, `-journal` included) copied while the source is
 *     locked. This is what Chrome's own importer does for a running browser.
 *
 * `node:sqlite` is loaded through `process.getBuiltinModule` rather than a static import: the bundler
 * must not try to resolve it, and an older Electron whose Node lacks it should answer "no driver"
 * rather than fail the whole import.
 */
import { copyFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { CookieStatement } from './cookies'

export interface SqliteStatement extends CookieStatement {
  all: () => unknown[]
  get?: (...params: unknown[]) => unknown
}

export interface SqliteDatabase {
  prepare: (sql: string) => SqliteStatement
  close: () => void
}

export interface SqliteModule {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => SqliteDatabase
  backup?: (database: SqliteDatabase, destination: string) => Promise<void>
}

let cached: SqliteModule | null | undefined

/** The runtime's `node:sqlite`, or null when this Electron's Node does not have it. */
export const loadSqlite = (): SqliteModule | null => {
  if (cached !== undefined) return cached
  const get = process.getBuiltinModule as ((id: string) => unknown) | undefined
  const loaded = get === undefined ? null : get('node:sqlite')
  if (typeof loaded !== 'object' || loaded === null || !('DatabaseSync' in loaded)) {
    cached = null
    return null
  }
  const module = loaded as SqliteModule
  cached = typeof module.DatabaseSync === 'function' ? module : null
  return cached
}

const isFile = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * A snapshot of `source` in `staging`, opened read-only. The caller closes it; `staging` is removed by
 * the importer on every path, because a leftover copy is somebody's browsing history in %TEMP%.
 */
export const openSnapshot = async (
  source: string,
  staging: string,
  name: string,
  module: SqliteModule | null = loadSqlite()
): Promise<SqliteDatabase> => {
  if (module === null) throw new Error('这个运行环境里没有可用的 SQLite 读取器')
  if (!(await isFile(source))) throw new Error('源文件不存在')
  const copy = join(staging, name)
  let copied = false
  if (module.backup !== undefined) {
    const database = new module.DatabaseSync(source, { readOnly: true })
    try {
      await module.backup(database, copy)
      copied = true
    } catch {
      // Locked or unsupported by this build: the file copy below is the fallback.
    } finally {
      database.close()
    }
  }
  if (!copied) {
    await copyFile(source, copy)
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (existsSync(source + suffix)) await copyFile(source + suffix, copy + suffix)
    }
  }
  return new module.DatabaseSync(copy, { readOnly: true })
}

/**
 * The profile's most recent session file (`Sessions/Session_*`), or null. `readdir` is injected so the
 * choice can be tested without a real browser profile.
 */
export const latestSessionFile = (
  profile: string,
  readdir: (dir: string) => string[],
  mtime: (path: string) => number
): string | null => {
  const dir = join(profile, 'Sessions')
  const files = readdir(dir)
    .filter((file) => file.startsWith('Session_'))
    .map((file) => join(dir, file))
  files.sort((a, b) => mtime(b) - mtime(a))
  return files[0] ?? null
}
