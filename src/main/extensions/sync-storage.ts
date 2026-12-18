/**
 * One-time repair for `chrome.storage.sync` after the library's local/sync split.
 *
 * `electron-chrome-extensions` used to hand extensions `Local Extension Settings` for `sync`, so an
 * extension's sync data sat mixed into its local area, while content scripts that touched
 * `chrome.storage.sync` created an empty `Sync Extension Settings/<id>` LevelDB on read. The package
 * patch (docs/extensions-phase2.md) points `sync` at its own area, but pre-split data is still in the
 * local area: without this, an extension that synced settings before the update reads an empty area.
 *
 * Once per profile, before extensions load:
 *   - Run a census of the local extension ids once, when the marker is first written: the ids that
 *     had a non-empty local database at that moment are the only ones that can ever be copied. An
 *     extension installed afterwards (or a local database created after the marker) is never in the
 *     census and its local data never reaches sync.
 *   - For a census id: if `Sync Extension Settings/<id>` is missing or provably empty, copy
 *     `Local Extension Settings/<id>` there atomically (no `LOCK` file; a crash leaves either the old
 *     empty directory or the complete copy, never a half copy).
 *   - If sync already has data, leave it alone. Merging missing keys would need Electron's storage API
 *     and is deliberately out of scope; overwriting newer sync data would be worse than a missed copy.
 *   - Record every examined extension id in a marker file, so an id is considered once.
 *   - A version-1 marker (the build with a 1s birthtime grace window) has no census: it is read
 *     conservatively and never triggers a new census, a copy, or a rewrite.
 *
 * Nothing here touches Electron, so the rules are tested with real temp directories.
 */
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const SYNC_SPLIT_MARKER = 'Aster Extension Sync Split'
const MARKER_VERSION = 2

interface SplitMarkerV1 {
  version: 1
  splitAt: number
  done: string[]
}

interface SplitMarker {
  version: 2
  splitAt: number
  /** Local extension ids that had a non-empty database when the split census ran. */
  census: string[]
  done: string[]
}

type ParsedMarker = SplitMarker | SplitMarkerV1

const isExtensionId = (value: string): boolean => /^[a-p]{32}$/.test(value)

const parseIdList = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null
  const ids = value.filter((id): id is string => typeof id === 'string' && isExtensionId(id))
  return [...new Set(ids)]
}

const parseMarker = (raw: string): ParsedMarker | null => {
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; splitAt?: unknown; census?: unknown; done?: unknown }
    if (typeof parsed.splitAt !== 'number' || !Number.isFinite(parsed.splitAt)) return null
    const done = parseIdList(parsed.done)
    if (done === null) return null
    if (parsed.version === 1) {
      return { version: 1, splitAt: parsed.splitAt, done }
    }
    if (parsed.version !== MARKER_VERSION) return null
    const census = parseIdList(parsed.census)
    if (census === null) return null
    return { version: MARKER_VERSION, splitAt: parsed.splitAt, census, done }
  } catch {
    return null
  }
}

const writeMarker = (storagePath: string, marker: SplitMarker): void => {
  mkdirSync(storagePath, { recursive: true })
  const target = join(storagePath, SYNC_SPLIT_MARKER)
  const staging = `${target}.tmp-${randomUUID()}`
  writeFileSync(staging, `${JSON.stringify(marker)}\n`, 'utf8')
  try {
    renameSync(staging, target)
  } catch (error) {
    rmSync(staging, { force: true })
    throw error
  }
}

/**
 * True when a Chromium LevelDB folder has no written entries: no `.ldb`/`.sst` tables and every
 * numbered `.log` WAL file is 0 bytes. A missing folder is not an empty database.
 */
export const isEmptyLevelDb = (dir: string): boolean => {
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      if (/\.(ldb|sst)$/i.test(entry.name)) return false
      if (/^\d+\.log$/i.test(entry.name)) {
        if (statSync(join(dir, entry.name)).size > 0) return false
      }
    }
    return true
  } catch {
    return false
  }
}

/**
 * Conservative guard: a filesystem that does not record a birthtime (`birthtimeMs = 0`, or a stat
 * that fails) cannot prove the database predates the split, and copying local data into sync is the
 * one mistake that cannot be undone. Whether an id predates the split is decided by the census, not
 * by timestamps.
 */
const hasBirthtime = (localDir: string, birthtimeOf: (path: string) => number): boolean => {
  try {
    return birthtimeOf(localDir) > 0
  } catch {
    return false
  }
}

const copyLocalToSync = (localDir: string, syncRoot: string, target: string): void => {
  mkdirSync(syncRoot, { recursive: true })
  const staging = `${target}.aster-split-${randomUUID()}`
  let backup: string | null = null
  try {
    cpSync(localDir, staging, {
      recursive: true,
      filter: (src) => !/[\\/]LOCK$/.test(src)
    })
    if (existsSync(target)) {
      backup = `${target}.aster-empty-${randomUUID()}`
      renameSync(target, backup)
    }
    renameSync(staging, target)
    if (backup !== null) rmSync(backup, { recursive: true, force: true })
  } catch (error) {
    if (backup !== null && !existsSync(target) && existsSync(backup)) {
      try {
        renameSync(backup, target)
      } catch {
        // The original empty directory could not be put back; the staging copy is still removed.
      }
    }
    try {
      rmSync(staging, { recursive: true, force: true })
    } catch {
      // Best-effort cleanup of the staging directory.
    }
    throw error
  }
}

/**
 * Run the one-time local-to-sync backfill for a profile's storage folder. Returns the extension ids
 * whose sync area was copied. Safe to call on every launch: the marker's census decides which ids
 * may be copied, and the marker makes later calls a no-op for ids already examined.
 */
export const splitSyncStorage = (
  storagePath: string,
  now: () => number = Date.now,
  birthtimeOf: (path: string) => number = (path) => statSync(path).birthtimeMs
): string[] => {
  if (storagePath === '') return []
  const markerPath = join(storagePath, SYNC_SPLIT_MARKER)
  const localRoot = join(storagePath, 'Local Extension Settings')
  const syncRoot = join(storagePath, 'Sync Extension Settings')

  let parsed: ParsedMarker | null = null
  if (existsSync(markerPath)) {
    parsed = parseMarker(readFileSync(markerPath, 'utf8'))
  }
  if (parsed !== null && parsed.version === 1) {
    // No census: a v1 marker only lists the ids it already examined. Anything else cannot be shown
    // to predate the split, so be conservative: no new census, no copy, and no rewrite.
    return []
  }
  const marker: SplitMarker | null = parsed

  let ids: string[] = []
  try {
    ids = readdirSync(localRoot).filter(isExtensionId)
  } catch {
    // No extension has stored anything in this profile yet.
  }

  const splitAt = marker?.splitAt ?? now()
  const census = new Set(
    marker?.census ?? ids.filter((id) => !isEmptyLevelDb(join(localRoot, id)))
  )
  const done = new Set(marker?.done ?? [])

  const copied: string[] = []
  for (const id of ids) {
    if (done.has(id)) continue
    if (!census.has(id)) {
      // Created after the census: post-split local data that belongs to the local area only.
      done.add(id)
      continue
    }
    const from = join(localRoot, id)
    if (isEmptyLevelDb(from) || !hasBirthtime(from, birthtimeOf)) {
      done.add(id)
      continue
    }
    const to = join(syncRoot, id)
    if (!existsSync(to) || isEmptyLevelDb(to)) {
      try {
        copyLocalToSync(from, syncRoot, to)
        copied.push(id)
      } catch (error) {
        console.warn(`[extensions] ${id}: could not give its sync area its own database`, error)
        continue
      }
    }
    // Sync already has data: left untouched on purpose (no overwrite, no missing-key merge).
    done.add(id)
  }

  if (marker === null || done.size !== marker.done.length) {
    writeMarker(storagePath, {
      version: MARKER_VERSION,
      splitAt,
      census: [...census].sort(),
      done: [...done].sort()
    })
  }
  return copied
}
