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
 *   - If `Sync Extension Settings/<id>` is missing or provably empty, copy
 *     `Local Extension Settings/<id>` there atomically (no `LOCK` file; a crash leaves either the old
 *     empty directory or the complete copy, never a half copy).
 *   - If sync already has data, leave it alone. Merging missing keys would need Electron's storage API
 *     and is deliberately out of scope; overwriting newer sync data would be worse than a missed copy.
 *   - Record every examined extension id in a marker file, so an id is considered once. An extension
 *     installed after the split already writes its local and sync areas separately and is never copied
 *     from local into sync.
 *
 * Nothing here touches Electron, so the rules are tested with real temp directories.
 */
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const SYNC_SPLIT_MARKER = 'Aster Extension Sync Split'
const MARKER_VERSION = 1

interface SplitMarker {
  version: 1
  splitAt: number
  done: string[]
}

const isExtensionId = (value: string): boolean => /^[a-p]{32}$/.test(value)

const parseMarker = (raw: string): SplitMarker | null => {
  try {
    const parsed = JSON.parse(raw) as Partial<SplitMarker>
    if (parsed.version !== MARKER_VERSION) return null
    if (typeof parsed.splitAt !== 'number' || !Number.isFinite(parsed.splitAt)) return null
    if (!Array.isArray(parsed.done)) return null
    return {
      version: MARKER_VERSION,
      splitAt: parsed.splitAt,
      done: parsed.done.filter((id): id is string => typeof id === 'string' && isExtensionId(id))
    }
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
 * Whether a local database predates the split. A filesystem that does not record birthtime is not
 * known to predate it, because copying local data into sync is the one mistake that cannot be undone.
 */
const existedBeforeSplit = (localDir: string, splitAt: number): boolean => {
  try {
    const stats = statSync(localDir)
    if (!(stats.birthtimeMs > 0)) return false
    return stats.birthtimeMs <= splitAt + 1000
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
 * whose sync area was copied. Safe to call on every launch: the marker makes later calls a no-op for
 * ids already examined.
 */
export const splitSyncStorage = (storagePath: string, now: () => number = Date.now): string[] => {
  if (storagePath === '') return []
  const markerPath = join(storagePath, SYNC_SPLIT_MARKER)
  const localRoot = join(storagePath, 'Local Extension Settings')
  const syncRoot = join(storagePath, 'Sync Extension Settings')

  let marker: SplitMarker | null = null
  if (existsSync(markerPath)) {
    marker = parseMarker(readFileSync(markerPath, 'utf8'))
  }
  const splitAt = marker?.splitAt ?? now()
  const done = new Set(marker?.done ?? [])

  let ids: string[] = []
  try {
    ids = readdirSync(localRoot).filter(isExtensionId)
  } catch {
    // No extension has stored anything in this profile yet.
  }

  const copied: string[] = []
  for (const id of ids) {
    if (done.has(id)) continue
    const from = join(localRoot, id)
    if (isEmptyLevelDb(from)) {
      done.add(id)
      continue
    }
    if (!existedBeforeSplit(from, splitAt)) {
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
    writeMarker(storagePath, { version: MARKER_VERSION, splitAt, done: [...done].sort() })
  }
  return copied
}
