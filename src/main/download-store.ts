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
 *   Cancelled is not interrupted either. The two used to be one state, and the list then offered a
 *   retry for a download the person had just chosen to stop. Only a user action writes `cancelled`;
 *   `interrupted` keeps meaning "stopped by something that was not you".
 *
 *   The list is bounded. `MAX_DOWNLOADS` rows, oldest dropped first. A browser that keeps every
 *   download it ever made is a memory leak wearing a history feature.
 */

import { existsSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

import { readJsonFile, writeJsonFileAtomic } from './store-file'
import type { DownloadState } from '../shared/ipc'

export type { DownloadState }

/** Every state a row may hold, in one place: the loader's whitelist reads this, not a second literal. */
export const DOWNLOAD_STATES: readonly DownloadState[] = ['running', 'done', 'failed', 'interrupted', 'cancelled']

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
  /** Set when an extension removed the finished file with `downloads.removeFile`; the row stays. */
  readonly removed?: boolean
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

/** When a download started, in the same shape a file manager would show. */
export const formatWhen = (ms: number): string => {
  if (!Number.isFinite(ms)) return ''
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * Windows device names. A file called `CON` cannot be created at all, and `CON.txt` is the same device
 * with a decorative extension - so the check is on the stem, not only on the whole name.
 */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/**
 * A filename that can only ever name a file inside its directory.
 *
 * The input comes from the server (`Content-Disposition` or the last url segment), which means it can be
 * `../../.ssh/authorized_keys`, `C:\Windows\System32\drivers\etc\hosts`, or a name with a NUL in it. The
 * rule here is subtractive rather than a sanitizer chain: take the last segment under either separator,
 * drop characters Windows refuses, drop the trailing dots and spaces Windows silently strips (a name in
 * the list must match the name on disk), and refuse the reserved device names by prefixing an underscore.
 * The result is a single path segment - never absolute, never `..`, never containing a separator.
 */
export const safeDownloadName = (input: string): string => {
  const last = input.split(/[\\/]/).pop() ?? ''
  let name = last
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '')
  if (name === '' || name === '.' || name === '..') return 'download'
  if (WINDOWS_RESERVED.test(name)) name = '_' + name
  if (name.length > 180) {
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 ? name.slice(dot) : ''
    name = name.slice(0, Math.max(1, 180 - ext.length)).replace(/[. ]+$/g, '') + ext
  }
  return name === '' || name === '.' || name === '..' ? 'download' : name
}

/** Whether `filePath` names an entry strictly inside `folder` (never the folder itself or a sibling). */
export const isInFolder = (filePath: string, folder: string): boolean => {
  const base = resolve(folder)
  const target = resolve(filePath)
  const prefix = base.endsWith(sep) ? base : base + sep
  return target !== base && target.startsWith(prefix)
}

/**
 * Where to put a download, given its actual name.
 *
 * Two guarantees, both tested:
 *   containment - the answer resolves inside `dir`. A name that would escape is replaced, not trusted;
 *   no overwrite - an existing file gets a ` (1)`, ` (2)` suffix, because two downloads named
 *                  `report.pdf` must not end with one of them silently eating the other.
 *
 * `exists` is injected so the suffix arithmetic can be tested without creating files.
 */
export const safeSavePath = (
  dir: string,
  filename: string,
  exists: (path: string) => boolean = existsSync
): string => {
  const base = resolve(dir)
  const prefix = base.endsWith(sep) ? base : base + sep

  const name = safeDownloadName(filename)
  const first = join(base, name)
  if (!resolve(first).startsWith(prefix)) return join(base, 'download')
  if (!exists(first)) return first

  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot) : ''
  const stem = ext === '' ? name : name.slice(0, dot)
  for (let index = 1; index <= 999; index++) {
    const candidate = join(base, `${stem} (${index})${ext}`)
    if (!exists(candidate)) return candidate
  }
  return join(base, `${Date.now()}-${name}`)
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
    if (!DOWNLOAD_STATES.includes(row.state as DownloadState)) continue
    clean.push({
      id: row.id,
      filename: row.filename,
      url: row.url,
      receivedBytes: Math.max(0, row.receivedBytes),
      totalBytes: Math.max(0, row.totalBytes),
      state: row.state as DownloadState,
      path: typeof row.path === 'string' ? row.path : '',
      ...(row.removed === true ? { removed: true } : {}),
      startedAt: row.startedAt
    })
  }
  return clean
}

/**
 * The download list, newest first, optionally written where it can be read again.
 *
 * It used to be memory only, on the argument that the file is the artefact. That is true of the bytes
 * and false of the list: after a restart the user remembers a download arrived, and a list that starts
 * empty teaches them the app forgot. So rows are persisted, with two rules that keep the list honest:
 *
 *   A `running` row cannot survive a restart. The item it referred to lived in the session, and that
 *   session is gone. It is loaded as `interrupted`, which is exactly what happened, instead of a row
 *   that claims to be progressing forever.
 *
 *   Progress is not written. `update` persists only when the *state* changes; a `progressing` event
 *   fires many times a second and writing the file that often would turn a download into disk churn.
 *
 * When constructed without a file (the tests), the store is the same in-memory list it always was.
 */
export class DownloadStore {
  private rows: DownloadRecord[] = []
  private readonly file: string | null

  constructor(
    file: string | null = null,
    private readonly writeFile: typeof writeJsonFileAtomic = writeJsonFileAtomic
  ) {
    this.file = file
    if (file !== null) this.rows = this.load(file)
  }

  private load(file: string): DownloadRecord[] {
    const read = readJsonFile<DownloadRecord[]>(
      file,
      (raw) => {
        // Strict on the root: a file that parses but is not a list is corrupt, not empty, and calling
        // it empty would let the next write replace whatever is left of it.
        if (!Array.isArray(raw)) throw new Error('the downloads file is not a list')
        return sanitizeDownloads(raw)
      },
      []
    )
    return read.value.map((row) => (row.state === 'running' ? { ...row, state: 'interrupted' as const } : row))
  }

  private write(): boolean {
    if (this.file === null) return true
    try {
      this.writeFile(this.file, this.rows)
      return true
    } catch {
      // A list that cannot be saved must not take the download with it; callers that need to report
      // failure (undo) read this answer.
      return false
    }
  }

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
    this.write()
    return { ...record }
  }

  /**
   * Put rows back after an undo.
   *
   * Merged rather than replaced: a download that arrived or progressed during the five seconds the
   * toast was up must not be rolled back because somebody undid a clear that happened before it. The
   * rows already in the list are the newer truth, so they stay in front and win for the same id;
   * restored rows go behind them in their old order.
   */
  restore(rows: readonly DownloadRecord[]): number {
    const present = new Set(this.rows.map((row) => row.id))
    const missing = rows.filter((row) => !present.has(row.id))
    if (missing.length === 0) return rows.length
    const before = this.rows
    this.rows = [...before, ...missing].slice(0, MAX_DOWNLOADS)
    if (!this.write()) {
      this.rows = before
      return 0
    }
    return rows.length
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
      ...((patch.removed ?? current.removed) === true ? { removed: true } : {}),
      startedAt: patch.startedAt ?? current.startedAt
    }
    this.rows[index] = next
    // Only a state or removed change is worth a write: progress updates arrive many times a second, and
    // a file write per chunk would make the store the slowest part of a download.
    if (next.state !== current.state || next.removed !== current.removed) this.write()
    return { ...next }
  }

  /**
   * Forget a row. The file stays where it is: `chrome.downloads.erase` removes history, not the user's
   * bytes, and a browser that deleted a downloaded file because an extension asked is not a browser.
   */
  remove(id: string): boolean {
    const next = this.rows.filter((row) => row.id !== id)
    if (next.length === this.rows.length) return false
    this.rows = next
    this.write()
    return true
  }

  clear(): void {
    this.rows = []
    this.write()
  }
}
