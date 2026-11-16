/**
 * Downloads, as a list rather than a transient bar.
 *
 * Every browser has to answer three questions about a download — what is arriving, how far along it
 * is, and where it went — and the answers have to survive the tab that started it. That is the whole
 * reason this is a store and not a `will-download` handler that shows a toast: a 400 MB download
 * outlives the page, the window in front of it, and quite often the user's attention.
 *
 * Nothing here touches Electron. The `will-download` event hands over an item with a small, awkward
 * interface (progress by event, a save path that is only final at the end), and this module is where
 * that interface is turned into rows. Kept apart so the rules below can be tested without a window.
 *
 * Three decisions worth writing down:
 *
 *   Rows are finished, not live. A download in progress is represented by an event that updates a
 *   row; the row itself holds the last thing that was true. A list that recomputes progress from a
 *   live object would need that object to still exist — and the object lives in `session`, which is
 *   exactly what this store exists to outlive.
 *
 *   Interrupted is not failed. Both stop the bytes, and only one of them is worth a red row: an
 *   interrupted download can be resumed by starting again, and calling it a failure teaches the user
 *   to distrust the list.
 *
 *   The list is bounded. `MAX_DOWNLOADS` rows, oldest dropped first. A browser that keeps every
 *   download it ever made is a memory leak wearing a history feature.
 */

export type DownloadState = 'running' | 'done' | 'failed' | 'interrupted'

export interface DownloadRecord {
  readonly id: string
  readonly filename: string
  readonly url: string
  /** Bytes so far. Not final while `state === 'running'`. */
  readonly receivedBytes: number
  /** Total size, or 0 when the server did not say. `receivedBytes / totalBytes` is not a percentage then. */
  readonly totalBytes: number
  readonly state: DownloadState
  /** Where it was saved. Empty until the download knows. */
  readonly path: string
  readonly startedAt: number
}

export const MAX_DOWNLOADS = 100

/** What `will-download`'s item looks like, as far as this module is concerned. */
export interface DownloadItemLike {
  getFilename(): string
  getURL(): string
  getReceivedBytes(): number
  getTotalBytes(): number
  getSavePath(): string
  isPaused(): boolean
}

/**
 * The state a download is in, from the two things Electron reports.
 *
 * `state` is the string Electron uses ('progressing' | 'completed' | 'cancelled' | 'interrupted'),
 * and it is read as data rather than trusted as a type: a value this build does not know must not
 * produce a row with an unknown state that no branch renders.
 */
export const stateFor = (state: string): DownloadState => {
  if (state === 'completed') return 'done'
  if (state === 'cancelled') return 'failed'
  if (state === 'interrupted') return 'interrupted'
  return 'running'
}

/** A percentage a person can read, or null when the server never said how big the file is. */
export const percentOf = (record: DownloadRecord): number | null => {
  if (record.totalBytes <= 0) return null
  const percent = Math.round((record.receivedBytes / record.totalBytes) * 100)
  return Math.min(100, Math.max(0, percent))
}

/** Human byte sizes. Binary units, because that is what file managers show. */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return '?'
  if (bytes < 1024) return bytes + ' B'
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return (value >= 10 ? Math.round(value) : Math.round(value * 10) / 10) + ' ' + units[unit]
}

/**
 * Keep a row only when it can be rendered.
 *
 * `id` is what `openFolder` and `clear` address, so a row without one is a row nothing can act on;
 * a filename without a url is a row with nothing to show. Anything that fails is dropped rather than
 * repaired: an invented filename in a download list is worse than a missing row.
 */
export const sanitizeDownloads = (raw: unknown): DownloadRecord[] => {
  if (!Array.isArray(raw)) return []
  const clean: DownloadRecord[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    if (clean.length >= MAX_DOWNLOADS) break
    const row = entry as Record<string, unknown>
    if (typeof row.id !== 'string' || row.id === '') continue
    if (typeof row.filename !== 'string' || row.filename === '') continue
    if (typeof row.url !== 'string' || row.url === '') continue
    if (typeof row.receivedBytes !== 'number' || !Number.isFinite(row.receivedBytes)) continue
    if (typeof row.totalBytes !== 'number' || !Number.isFinite(row.totalBytes)) continue
    if (typeof row.startedAt !== 'number' || !Number.isFinite(row.startedAt)) continue
    if (row.state !== 'running' && row.state !== 'done' && row.state !== 'failed' && row.state !== 'interrupted') {
      continue
    }
    clean.push({
      id: row.id,
      filename: row.filename,
      url: row.url,
      receivedBytes: Math.max(0, row.receivedBytes),
      totalBytes: Math.max(0, row.totalBytes),
      state: row.state,
      path: typeof row.path === 'string' ? row.path : '',
      startedAt: row.startedAt
    })
  }
  return clean
}

/**
 * The download list, newest first.
 *
 * Deliberately in memory only. A download that finished is history; the *file* is the artefact, and
 * it is on disk where the user put it. Persisting this list would mean a stale row outliving its
 * file, and a list that offers to open a folder for a file that is gone.
 */
export class DownloadStore {
  private rows: DownloadRecord[] = []

  list(): DownloadRecord[] {
    return this.rows.map((row) => ({ ...row }))
  }

  get(id: string): DownloadRecord | undefined {
    const row = this.rows.find((entry) => entry.id === id)
    return row === undefined ? undefined : { ...row }
  }

  /** Add or replace a row, newest first, bounded. Returns the row as stored. */
  upsert(record: DownloadRecord): DownloadRecord {
    this.rows = [record, ...this.rows.filter((row) => row.id !== record.id)].slice(0, MAX_DOWNLOADS)
    return { ...record }
  }

  /** Update a row in place. Returns undefined for an id this store does not know. */
  update(id: string, patch: Partial<Omit<DownloadRecord, 'id'>>): DownloadRecord | undefined {
    const index = this.rows.findIndex((row) => row.id === id)
    if (index < 0) return undefined
    const current = this.rows[index] as DownloadRecord
    // Spelled out rather than spread: a spread of a partial type widens every field to optional,
    // and the row would then be allowed to lose its filename halfway through a download.
    const next: DownloadRecord = {
      id: current.id,
      filename: patch.filename ?? current.filename,
      url: patch.url ?? current.url,
      receivedBytes: patch.receivedBytes ?? current.receivedBytes,
      totalBytes: patch.totalBytes ?? current.totalBytes,
      state: patch.state ?? current.state,
      path: patch.path ?? current.path,
      startedAt: patch.startedAt ?? current.startedAt
    }
    this.rows[index] = next
    return { ...next }
  }

  clear(): void {
    this.rows = []
  }
}
