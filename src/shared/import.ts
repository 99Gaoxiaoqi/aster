/**
 * Importing from another browser: the wire shapes both processes agree on.
 *
 * One list of categories, one result shape per category. The surface has to be able to say what was
 * added, what was skipped and why something failed, per category, because "导入完成" without numbers is
 * indistinguishable from "found nothing" and from "only cookies failed".
 *
 * No cookie names or values ever appear in these types: they cross IPC in the other direction (source →
 * main) and never go to the renderer, a log, or a file.
 */

/** The Chromium-family browsers this build reads. */
export type ImportSourceId = 'chrome' | 'edge' | 'brave' | 'vivaldi' | 'arc' | 'dia'

/** The five things an import may bring. Each is independent: one failing never blocks the others. */
export type ImportCategory = 'cookies' | 'bookmarks' | 'history' | 'tabs' | 'extensions'

export const IMPORT_CATEGORIES: readonly ImportCategory[] = [
  'cookies',
  'bookmarks',
  'history',
  'tabs',
  'extensions'
]

/** One source profile, as the detection step reports it. */
export interface ImportProfileInfo {
  /** The user data directory's child, e.g. `Default` or `Profile 1`. */
  dir: string
  /** The name the source browser gives it (Local State → profile.info_cache). */
  name: string
  /** Newest mtime among the profile folder and the files a browser writes as you browse. */
  lastUsed: number
}

/** A browser found on this machine. Empty `profiles` means found but unreadable, or not installed. */
export interface ImportSourceInfo {
  id: ImportSourceId
  name: string
  profiles: ImportProfileInfo[]
  /** The source browser's process is up. The import still runs: databases are snapshotted. */
  running: boolean
}

/** What one category would bring, counted without importing anything. */
export interface ImportPreviewCounts {
  /** Sites with importable cookies (unexpired, unpartitioned). */
  cookies?: number
  /** Cookies that are app-bound (`v20`) and cannot come over; counted so the UI can say so. */
  appBoundCookies?: number
  bookmarks?: number
  history?: number
  tabs?: number
  extensions?: number
}

export interface ImportPreview {
  sourceId: ImportSourceId
  profileDir: string
  counts: ImportPreviewCounts
  /** Why a category could not be counted (it is then absent from `counts`). */
  problems: string[]
}

/** One source profile the person chose, with its categories and where it lands. */
export interface ImportProfileChoice {
  profileDir: string
  /** The name the source browser gives the profile; the created Aster profile takes it. */
  profileName?: string
  categories: ImportCategory[]
  /**
   * The Aster profile a caller pinned this source profile to. Absent: the runner decides - the first
   * source profile goes to Default, every later one gets a profile named after it.
   */
  targetProfileId?: string
}

export interface ImportRequest {
  sourceId: ImportSourceId
  profiles: ImportProfileChoice[]
}

export type ImportStatus = 'done' | 'partial' | 'failed' | 'skipped'

/** One category's outcome. `imported + skipped + failed` is every row the category looked at. */
export interface ImportCategoryResult {
  category: ImportCategory
  status: ImportStatus
  imported: number
  skipped: number
  failed: number
  /** One sentence for the person; never a path, a cookie value, or a stack. */
  message?: string
  /** The reasons, bounded in count, for a category that partly failed. */
  problems?: string[]
}

/** What one source profile became. */
export interface ImportProfileResult {
  sourceDir: string
  /** The Aster profile the data landed in. */
  targetProfileId: string
  targetProfileName: string
  results: ImportCategoryResult[]
}

export interface ImportRunResult {
  profiles: ImportProfileResult[]
}

/**
 * The answer to a run request. `busy` is a real answer, not an error: two imports at once would copy
 * extension data and cookies over each other, so the second says so and the first finishes.
 */
export type ImportRunAnswer =
  | { status: 'done'; result: ImportRunResult }
  | { status: 'busy'; message: string }
  | { status: 'refused'; message: string }
