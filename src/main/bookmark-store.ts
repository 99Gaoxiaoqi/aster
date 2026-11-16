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
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface Bookmark {
  url: string
  title: string
  addedAt: number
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
  private data: Bookmark[]
  private readonly file: string

  constructor(file: string = defaultFile()) {
    this.file = file
    this.data = this.load()
  }

  private load(): Bookmark[] {
    try {
      if (!existsSync(this.file)) return []
      return sanitizeBookmarks(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch {
      // A truncated file is a write that was interrupted. Losing bookmarks is bad; refusing to start
      // because of them is worse, and the user can still add the important ones again.
      return []
    }
  }

  private write(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8')
      renameSync(tmp, this.file)
    } catch {
      // A bookmark that cannot be written must not take the window down with it.
    }
  }

  list(): Bookmark[] {
    return this.data.map((bookmark) => ({ ...bookmark }))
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
    this.data = [bookmark, ...this.data.filter((entry) => entry.url !== bookmark.url)].slice(0, MAX_BOOKMARKS)
    this.write()
    return { ...bookmark }
  }

  remove(url: string): boolean {
    const before = this.data.length
    this.data = this.data.filter((entry) => entry.url !== url)
    if (this.data.length === before) return false
    this.write()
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
