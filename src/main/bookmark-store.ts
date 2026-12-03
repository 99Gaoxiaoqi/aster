/**
 * Bookmarks on disk.
 *
 * A bookmark is deliberately a **snapshot of a moment**, not a live view: the title recorded when the
 * user pressed Ctrl+D stays even if the page is renamed tomorrow, because the bookmark is what they
 * meant to come back to. That is why `title` is stored rather than looked up later - and why a missing
 * title is stored as the url, not as an empty string that renders as a blank row.
 *
 * Ordering is newest first and stable: adding a url that is already saved moves it to the top and
 * updates its time, because "save this page" on a page you saved last month means "this is current".
 * That also keeps the file free of duplicates, which matters because the id is the url - there is no
 * second identity to fall back on when the same page is saved twice under different titles.
 *
 * Everything is validated on load: a hand-edited file must not be able to produce a row that is not a
 * link, or a list long enough to hang the page.
 */
import { existsSync, unlinkSync } from 'node:fs'

import { readJsonFile, writeJsonFileAtomic } from './store-file'
import { looksGarbled } from './text-repair'
import { join } from 'node:path'

export interface Bookmark {
  url: string
  title: string
  addedAt: number
  /** Set on rows whose title looks like UTF-8 read as GBK. Advisory; the stored title is untouched. */
  suspectEncoding?: boolean
}

/** Enough to cover real use, small enough that the page stays a page. */
const MAX_BOOKMARKS = 2000
const MAX_TITLE = 300
const MAX_URL = 2048

const defaultFile = (): string => {
  const electron = require('electron') as typeof import('electron')
  return join(electron.app.getPath('userData'), 'bookmarks.json')
}

/**
 * Keep a row only when it can be one: a url the browser can navigate to, a title that is text, a time
 * that is a time.
 *
 * `aster://` and `file://` are refused on purpose. The first would bookmark an internal page that the
 * list cannot meaningfully return to (bookmarks live in the app's own new tab space), the second puts a
 * local path into a page that is then rendered as html - and `javascript:` is refused for the obvious
 * reason. Anything the app cannot put in an `href` safely is not a bookmark.
 */
const asBookmark = (raw: unknown): Bookmark | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const source = raw as Record<string, unknown>
  if (typeof source.url !== 'string' || typeof source.title !== 'string') return null
  if (typeof source.addedAt !== 'number' || !Number.isFinite(source.addedAt)) return null

  const url = source.url.trim()
  if (url.length === 0 || url.length > MAX_URL) return null
  if (!/^https?:\/\//i.test(url)) return null
  if (/[\u0000-\u001f]/.test(url)) return null

  const title = source.title.trim().slice(0, MAX_TITLE)
  return { url, title: title === '' ? url : title, addedAt: source.addedAt }
}

export const sanitizeBookmarks = (raw: unknown): Bookmark[] => {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const clean: Bookmark[] = []
  for (const entry of raw) {
    if (clean.length >= MAX_BOOKMARKS) break
    const bookmark = asBookmark(entry)
    if (bookmark === null) continue
    if (seen.has(bookmark.url)) continue
    seen.add(bookmark.url)
    clean.push(bookmark)
  }
  return clean
}

export class BookmarkStore {
  /**
   * Where the unreadable file was moved, if there was one. A surface can show this instead of pretending
   * the list is simply empty - "your bookmarks could not be read; the old file is at X" is a different
   * message from "you have no bookmarks".
   */
  private corruptCopy: string | null = null;

  corruptFile(): string | null {
    return this.corruptCopy
  }

  private data: Bookmark[]
  /** Urls whose title looks damaged. Rebuilt from the file; never written back. */
  private readonly suspects = new Set<string>()
  private readonly file: string

  constructor(
    file: string = defaultFile(),
    private readonly writeFile: typeof writeJsonFileAtomic = writeJsonFileAtomic
  ) {
    this.file = file
    this.data = this.load()
    for (const bookmark of this.data) {
      if (looksGarbled(bookmark.title)) this.suspects.add(bookmark.url)
    }
  }

  /**
   * Read the file, and move an unreadable one aside before starting empty.
   *
   * The move matters more than the fallback: without it, the next save would overwrite the only copy of a
   * file the user might still be able to repair by hand. Keep the bytes, lose the feature for one launch.
   */
  private load(): Bookmark[] {
    const read = readJsonFile<Bookmark[]>(
      this.file,
      (raw) => {
        // Strict on the root only. A file that parses but is not a list is corrupt, not empty: merging it
        // would hide the loss inside a plausible-looking result, and the list would then be overwritten.
        if (!Array.isArray(raw)) throw new Error('the bookmarks file is not a list')
        return sanitizeBookmarks(raw)
      },
      [],
    )
    if (read.ok === 'recovered') this.corruptCopy = read.backup ?? read.file
    return read.value
  }

  private write(): boolean {
    // The same layer that reads: a write that touches the real file directly can leave it half-written, and
    // half-written is exactly the state the read side has to recover from. Fixing only the read half would
    // have left the creator of corrupt files in place.
    //
    // The answer is returned, not swallowed: a caller that shows "saved" before the bytes are on disk is
    // the silent-success bug this store must not have. Disk full, a read-only file and an antivirus lock
    // are all real, and all have to reach the surface.
    try {
      this.writeFile(this.file, this.data)
      return true
    } catch {
      return false
    }
  }

  list(): Bookmark[] {
    return this.data.map((bookmark) => this.decorate(bookmark))
  }

  /** The row plus the advisory flag; the flag never enters the file. */
  private decorate(bookmark: Bookmark): Bookmark {
    return this.suspects.has(bookmark.url)
      ? { ...bookmark, suspectEncoding: true }
      : { ...bookmark }
  }

  /**
   * Search titles and urls, newest first.
   *
   * Matching is case-insensitive and on the literal text; a bookmark list is small and a person
   * searching it is typing a word they saw, not building a query. An empty query is the whole list
   * rather than nothing, because a search box that is empty and a list that is empty must not look
   * the same.
   */
  query(text: string): Bookmark[] {
    const needle = text.trim().toLowerCase()
    const matches = needle === ''
      ? this.data
      : this.data.filter(
          (bookmark) =>
            bookmark.title.toLowerCase().includes(needle) || bookmark.url.toLowerCase().includes(needle)
        )
    return matches.map((bookmark) => this.decorate(bookmark))
  }

  count(): number {
    return this.data.length
  }

  /**
   * Save a page, or move it to the top if it is already saved.
   *
   * Returns the bookmark as stored, so the caller can render the title that was actually kept rather
   * than the one it hoped for - the same contract as `setAppearance` and `setLevel`.
   */
  add(url: string, title: string, now: number = Date.now()): Bookmark | null {
    const bookmark = asBookmark({ url, title, addedAt: now })
    if (bookmark === null) return null
    const before = this.data
    const next = [bookmark, ...before.filter((entry) => entry.url !== bookmark.url)].slice(0, MAX_BOOKMARKS)
    // Commit to memory only after the file accepted the new list. Returning a row that is not on disk
    // is what let the star fill while the library stayed unchanged.
    this.data = next
    if (!this.write()) {
      this.data = before
      return null
    }
    if (looksGarbled(bookmark.title)) this.suspects.add(bookmark.url)
    else this.suspects.delete(bookmark.url)
    return this.decorate(bookmark)
  }

  /**
   * Put a bookmark back after an undo, keeping its original time and position.
   *
   * `add` is the save verb: it stamps now and moves the row to the front. An undo is not a save, and
   * restoring through `add` would reorder the list and lose the moment the bookmark was taken.
   */
  restore(bookmark: Bookmark, index: number): Bookmark | null {
    const entry = asBookmark(bookmark)
    if (entry === null) return null
    const existing = this.data.find((row) => row.url === entry.url)
    if (existing !== undefined) return this.decorate(existing)
    const before = this.data
    const next = [...before]
    const at = Number.isFinite(index) ? Math.min(Math.max(Math.trunc(index), 0), next.length) : next.length
    next.splice(at, 0, entry)
    this.data = next.slice(0, MAX_BOOKMARKS)
    if (!this.write()) {
      this.data = before
      return null
    }
    if (looksGarbled(entry.title)) this.suspects.add(entry.url)
    return this.decorate(entry)
  }

  /**
   * Change a saved page's title, keeping its identity and its place.
   *
   * `add` is the save verb and moves the row to the top; an extension renaming a bookmark
   * (chrome.bookmarks.update) is not saving it again, so the two must not be the same call.
   */
  rename(url: string, title: string): Bookmark | null {
    const existing = this.data.find((entry) => entry.url === url)
    if (existing === undefined) return null
    const cleaned = asBookmark({ ...existing, title })
    if (cleaned === null) return null
    const before = this.data
    this.data = before.map((entry) => (entry.url === url ? cleaned : entry))
    if (!this.write()) {
      this.data = before
      return null
    }
    if (looksGarbled(cleaned.title)) this.suspects.add(url)
    else this.suspects.delete(url)
    return this.decorate(cleaned)
  }

  remove(url: string): boolean {
    const before = this.data
    const next = before.filter((entry) => entry.url !== url)
    if (next.length === before.length) return false
    this.data = next
    if (!this.write()) {
      this.data = before
      return false
    }
    this.suspects.delete(url)
    return true
  }

  has(url: string): boolean {
    return this.data.some((entry) => entry.url === url)
  }

  clear(): void {
    this.data = []
    this.write()
  }

  /** Tests only: prove the file itself is gone, not merely empty. */
  deleteFile(): void {
    try {
      if (existsSync(this.file)) unlinkSync(this.file)
    } catch {
      // best effort
    }
  }
}
