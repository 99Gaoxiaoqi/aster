/**
 * Importing bookmarks from another browser, without touching that browser's files.
 *
 * Three rules, and each of them exists because the opposite is a real way to lose someone's data:
 *
 *   Read-only. Chrome and Edge keep `Bookmarks` in their profile directory and hold a lock on the
 *   history database while they run. This module only ever reads the bookmarks file as text - it never
 *   opens the source database, never copies into the source directory, and never writes anywhere except
 *   where the caller puts the result. "Import" must be safe to run while the other browser is open,
 *   because that is when people run it.
 *
 *   Several profiles are the normal case, not the exception. `Default` is only the first one; anybody
 *   who ever made a work profile has `Profile 1`, `Profile 2`, and their bookmarks live there. A loader
 *   that hardcodes `Default` silently imports nothing for those people.
 *
 *   Zero imported is not one situation. "No browser found", "found it but the format is not what I know"
 *   and "you did not pick anything" are three different truths, and a single "nothing to import" teaches
 *   people the feature is broken. The three are named here so the caller cannot flatten them.
 *
 * The url rewriting that a downloaded page or an internal page needs is deliberately absent: only
 * `http(s)` urls are imported. `chrome://`, `file://` and `javascript:` bookmarks are somebody's other
 * browser's internals, not pages this one can open.
 */

export type BrowserKind = 'chrome' | 'edge'

export interface ImportedBookmark {
  readonly url: string
  readonly title: string
  /** Folder path inside the source browser, joined with ` / `; empty for a top-level bookmark. */
  readonly folder: string
}

export type EmptyReason = 'not-found' | 'format-changed' | 'not-selected'

export interface ParseResult {
  readonly bookmarks: ImportedBookmark[]
  /** Problems that did not stop the import, in the order they were met. */
  readonly problems: string[]
  /**
   * Whether the file was a bookmarks file at all.
   *
   * Deliberately not "had no problems": a real file routinely contains bookmarks this browser cannot open
   * (`chrome://`, `file://`) and duplicates, and calling that unreadable would make the wizard tell people
   * their perfectly good profile is broken. This is true when the JSON parsed and had a `roots` object.
   */
  readonly readable: boolean
}

/** Where a browser keeps its `Bookmarks` file, `Default` first and then `Profile N` in numeric order. */
export const bookmarkFileCandidates = (browser: BrowserKind, localAppData: string): string[] => {
  const userData =
    browser === 'chrome'
      ? `${localAppData}\\Google\\Chrome\\User Data`
      : `${localAppData}\\Microsoft\\Edge\\User Data`
  const list = ['Default']
  // A fixed upper bound: profiles are appended by hand-editing directories, and scanning to 1000 would
  // make a typo look like a slow disk.
  for (let index = 1; index <= 20; index++) list.push(`Profile ${index}`)
  return list.map((profile) => `${userData}\\${profile}\\Bookmarks`)
}

/**
 * The bookmarks in a Chrome/Edge `Bookmarks` file.
 *
 * The format nests: `roots.bookmark_bar.children` holds urls and folders, and a folder holds more of the
 * same. Anything unexpected is reported in `problems` and skipped, because one malformed folder should
 * cost its own contents, not the whole import.
 */
export const parseBookmarks = (text: string): ParseResult => {
  const problems: string[] = []

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { bookmarks: [], problems: ['the file is not valid JSON'], readable: false }
  }

  const roots = (parsed as { roots?: Record<string, unknown> }).roots
  if (roots === undefined || typeof roots !== 'object' || roots === null) {
    return { bookmarks: [], problems: ['the file has no "roots" object'], readable: false }
  }

  const bookmarks: ImportedBookmark[] = []
  const seen = new Set<string>()

  const walk = (node: unknown, folder: string): void => {
    if (typeof node !== 'object' || node === null) return
    const entry = node as { type?: unknown; name?: unknown; url?: unknown; children?: unknown }
    if (entry.type === 'url') {
      const url = typeof entry.url === 'string' ? entry.url : ''
      // `http(s)` only: the rest are the other browser's internals and cannot be opened here.
      if (!/^https?:\/\//i.test(url)) {
        problems.push(`skipped a url this browser cannot open: ${url.slice(0, 60)}`)
        return
      }
      if (seen.has(url)) {
        // The same page is often saved in two folders. One entry is the honest import.
        problems.push(`skipped a duplicate: ${url.slice(0, 60)}`)
        return
      }
      seen.add(url)
      bookmarks.push({ url, title: typeof entry.name === 'string' ? entry.name : '', folder })
      return
    }
    if (entry.type === 'folder' || Array.isArray(entry.children)) {
      const name = typeof entry.name === 'string' ? entry.name : ''
      const nested = folder === '' ? name : name === '' ? folder : `${folder} / ${name}`
      const children = Array.isArray(entry.children) ? entry.children : []
      for (const child of children) walk(child, nested)
      return
    }
    // `roots` also contains `sync_transaction_version` style scalars; those are not bookmarks.
  }

  for (const [key, value] of Object.entries(roots)) walk(value, key === 'bookmark_bar' ? '' : key)
  if (bookmarks.length === 0 && problems.length === 0) problems.push('the file contains no bookmarks')
  return { bookmarks, problems, readable: true }
}

/** What to tell someone when an import produced nothing. Three situations, three sentences. */
export const describeEmpty = (reason: EmptyReason): string => {
  if (reason === 'not-found') return '没有找到 Chrome 或 Edge 的书签文件。'
  if (reason === 'format-changed') return '找到了书签文件，但格式和预期不同，没有导入任何条目。'
  return '你这次没有选择要导入的内容。'
}

/**
 * Which bookmarks are new, given the urls that already exist.
 *
 * Importing twice must not double the list, and "skip the second import entirely" is the wrong rule: the
 * other browser may have gained bookmarks in between. Dedupe by url, keep the new ones.
 */
export const freshBookmarks = (
  incoming: readonly ImportedBookmark[],
  existingUrls: Iterable<string>
): ImportedBookmark[] => {
  const seen = new Set(existingUrls)
  const fresh: ImportedBookmark[] = []
  for (const bookmark of incoming) {
    if (seen.has(bookmark.url)) continue
    seen.add(bookmark.url)
    fresh.push(bookmark)
  }
  return fresh
}

/** One profile as the scan reports it: how many bookmarks it has, and whether it could be read at all. */
export interface ProfileScan {
  readonly path: string
  readonly bookmarkCount: number
  readonly readable: boolean
}

/**
 * What a scan finds, given a reader the caller supplies.
 *
 * `readText` is injected rather than imported so this stays a pure function of "which files exist and what
 * they say": the caller owns the filesystem, and the tests own the fixture. A reader that returns `null`
 * means "this file is not there", which is how a machine without Chrome is represented - not as an
 * exception, because "no such file" is the normal answer, not a failure.
 */
export const scanProfiles = (
  browser: BrowserKind,
  localAppData: string,
  readText: (path: string) => string | null
): { profiles: ProfileScan[]; problems: string[] } => {
  const profiles: ProfileScan[] = []
  const problems: string[] = []
  for (const candidate of bookmarkFileCandidates(browser, localAppData)) {
    const text = readText(candidate)
    if (text === null) continue
    const parsed = parseBookmarks(text)
    // A profile that exists but cannot be parsed is still reported: "found it, cannot read it" is a
    // different situation from "not installed", and the wizard has to be able to say which one.
    profiles.push({ path: candidate, bookmarkCount: parsed.bookmarks.length, readable: parsed.readable })
    for (const problem of parsed.problems) problems.push(`${candidate}: ${problem}`)
  }
  return { profiles, problems }
}

/** The result of turning one or more profile files into the bookmarks to add. */
export interface ImportPlan {
  readonly bookmarks: ImportedBookmark[]
  readonly skipped: number
  readonly problems: string[]
}

/**
 * What an import would add, without adding it.
 *
 * The caller passes the files it intends to read and the urls that already exist; this returns the new
 * bookmarks and a count of the ones dropped as duplicates. Separating the decision from the write is what
 * lets the wizard show "12 new, 3 already there" before anything changes.
 */
export const planImport = (
  files: ReadonlyArray<{ path: string; text: string }>,
  existingUrls: Iterable<string>
): ImportPlan => {
  const problems: string[] = []
  const collected: ImportedBookmark[] = []
  for (const file of files) {
    const parsed = parseBookmarks(file.text)
    collected.push(...parsed.bookmarks)
    for (const problem of parsed.problems) problems.push(`${file.path}: ${problem}`)
  }
  const existing = new Set(existingUrls)
  const deduped = new Set<string>()
  const fresh: ImportedBookmark[] = []
  let skipped = 0
  for (const bookmark of collected) {
    if (existing.has(bookmark.url) || deduped.has(bookmark.url)) {
      skipped++
      continue
    }
    deduped.add(bookmark.url)
    fresh.push(bookmark)
  }
  return { bookmarks: fresh, skipped, problems }
}
