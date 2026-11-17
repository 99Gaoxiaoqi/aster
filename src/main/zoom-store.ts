/**
 * Per-site zoom levels on disk.
 *
 * Kept out of `settings.json` on purpose: this is browsing state, not a preference somebody chose on a
 * settings page. It changes while the user is reading, it grows one entry per site, and if it is lost
 * nothing is misconfigured - the pages just come back at 100%. `session.json` lives under the same rule
 * for the same reason, and mixing it into the settings file would also mean a zoom level could be
 * overwritten by a settings write that never meant to touch it.
 *
 * The file is a flat map of `https://host` -> multiplier. Every entry is validated on load, because a
 * hand-edited or half-written map must not be able to produce a zoom factor outside the range the
 * arithmetic allows - `clampZoom` is the single place that decides what a number means, and this file
 * does not get to bypass it.
 */
import { existsSync, unlinkSync } from 'node:fs'

import { readJsonFile, writeJsonFileAtomic } from './store-file'
import { join } from 'node:path'

import { clampZoom, zoomKey } from './zoom'

const MAX_ENTRIES = 500

type ZoomLevels = Record<string, number>

/** `electron` required lazily so a test can construct the store with an explicit path. */
const defaultFile = (): string => {
  const electron = require('electron') as typeof import('electron')
  return join(electron.app.getPath('userData'), 'zoom.json')
}

/**
 * Keep an entry only when both halves are usable.
 *
 * The key has to be a url this app would actually ask about: an `aster://` key would never be read,
 * because `zoomKey()` refuses to produce one, and keeping it would let the file grow entries nothing
 * can ever consume. The value goes through `clampZoom`, so a stored `99` becomes the maximum rather
 * than an unreadable page.
 *
 * More entries than `MAX_ENTRIES` keeps the first ones rather than dropping the whole file: a full map
 * is a stale map, not a corrupt one.
 */
export const sanitizeZoomLevels = (raw: unknown): ZoomLevels => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const clean: ZoomLevels = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(clean).length >= MAX_ENTRIES) break
    if (typeof value !== 'number') continue
    if (!Number.isFinite(value)) continue
    if (zoomKey(key) !== key) continue
    clean[key] = clampZoom(value)
  }
  return clean
}

export class ZoomStore {
  /** Where an unreadable zoom file was moved, so the loss can be reported rather than discovered. */
  private corruptCopy: string | null = null

  corruptFile(): string | null {
    return this.corruptCopy
  }

  private data: ZoomLevels
  private readonly file: string

  constructor(file: string = defaultFile()) {
    this.file = file
    this.data = this.load()
  }

  /**
   * Losing a zoom level is a small loss, but it is still a loss: the file goes through the shared layer so a
   * broken one is copied aside instead of being overwritten by the next save.
   */
  private load(): ZoomLevels {
    const read = readJsonFile<ZoomLevels>(this.file, (raw) => sanitizeZoomLevels(raw), {})
    if (read.ok === 'recovered') this.corruptCopy = read.backup ?? read.file
    return read.value
  }

  private write(): void {
    try {
      writeJsonFileAtomic(this.file, this.data)
    } catch {
      // Losing a zoom level must never take the window down with it.
    }
  }

  /** Every remembered level, as a copy nobody can mutate behind the store's back. */
  all(): ZoomLevels {
    return { ...this.data }
  }

  /** The level for a url, or 1 when it was never set. Unknown and unset are the same answer. */
  levelFor(url: string): number {
    const key = zoomKey(url)
    if (key === null) return 1
    return this.data[key] ?? 1
  }

  /** Store a level, clamped, and return what was actually kept rather than what was asked for. */
  setLevel(url: string, factor: number): number {
    const key = zoomKey(url)
    const value = clampZoom(factor)
    if (key === null) return value
    if (value === 1) {
      // 100% is the default, so keeping an entry for it would grow the file with rows that mean
      // "nothing". Removing it also makes `all()` readable as "the sites where the user zoomed".
      delete this.data[key]
    } else {
      this.data[key] = value
    }
    this.write()
    return value
  }

  forget(url: string): void {
    const key = zoomKey(url)
    if (key === null) return
    if (this.data[key] === undefined) return
    delete this.data[key]
    this.write()
  }

  /** Drop the whole map. Used by nothing yet; it exists so "reset everything" has one call. */
  clear(): void {
    this.data = {}
    this.write()
  }

  /** Only for tests that need to prove the file itself is gone, not just empty. */
  deleteFile(): void {
    try {
      if (existsSync(this.file)) unlinkSync(this.file)
    } catch {
      // best effort
    }
  }
}
