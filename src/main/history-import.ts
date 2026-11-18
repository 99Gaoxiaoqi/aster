/**
 * Reading another browser's history without touching the file it is using.
 *
 * Chrome and Edge keep `History` open while they run, and on Windows that means a shared lock: opening
 * the file in place fails, and copying it while they write can produce a torn copy. So the shape is fixed
 * regardless of which database library is used later:
 *
 *   copy to a private temporary directory -> read the copy -> delete the copy
 *
 * The three failure branches are separate answers because they need different words in the wizard:
 * the source is missing (not installed, or never used), the source is locked (the other browser is open -
 * the common case, and the reason the user is told to close it), and the copy read failed (the format is
 * not what we know). "Import failed" for all three teaches nothing.
 *
 * Two things this module never does, both deliberate:
 *
 *   It never logs or returns the source path. A history path contains the Windows user name, and a path in
 *   a message is the first half of a credential leak in a bug report.
 *
 *   It never leaves the copy behind, including when reading throws. A copy of somebody's browsing history
 *   sitting in `%TEMP%` is worse than not importing at all.
 *
 * The io is injected: the orchestration is what can be wrong, and it can be tested with a fake that fails
 * on demand.
 */

export interface HistoryRow {
  readonly url: string
  readonly title: string
  /** Chrome stores microseconds since 1601-01-01; the caller converts, not this module. */
  readonly visitTime: number
}

export type HistoryImportResult =
  | { readonly status: 'ok'; readonly rows: HistoryRow[]; readonly copyDeleted: boolean }
  /** Not installed, or a profile that never used it. */
  | { readonly status: 'source-missing' }
  /** Another browser holds it open. The message must not contain the path. */
  | { readonly status: 'source-locked'; readonly code: string }
  /** The copy existed but could not be read as history. */
  | { readonly status: 'read-failed'; readonly detail: string; readonly copyDeleted: boolean }
  /** The copy could not be made at all (disk full, permissions). */
  | { readonly status: 'copy-failed'; readonly code: string }

export interface ImportIo {
  readonly exists: (path: string) => boolean
  /** Throws when the source is locked or unreadable; the thrown value's `code` is reported, not the path. */
  readonly copy: (from: string, to: string) => void
  readonly readRows: (path: string) => HistoryRow[]
  readonly remove: (path: string) => void
}

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : 'unknown'
}

/** Codes that mean "the other browser is holding it", as opposed to "the copy could not be made". */
const LOCK_CODES = new Set(['EBUSY', 'EAGAIN', 'EPERM', 'EACCES', 'ELOCKED'])

/**
 * Copy, read, delete - with the copy removed on every path.
 *
 * `copyPath` is passed in rather than generated here so the caller decides which private directory to use
 * (and so a test can name it). The caller is responsible for that directory being private; this module
 * only guarantees it does not survive the call.
 */
export const importHistory = (source: string, copyPath: string, io: ImportIo): HistoryImportResult => {
  if (!io.exists(source)) return { status: 'source-missing' }

  try {
    io.copy(source, copyPath)
  } catch (error) {
    // A locked source and a full disk are different problems with different advice. Reporting every copy
    // failure as "close the other browser" would send somebody to do something that cannot help.
    const code = codeOf(error)
    if (LOCK_CODES.has(code)) return { status: 'source-locked', code }
    return { status: 'copy-failed', code }
  }

  try {
    const rows = io.readRows(copyPath)
    let copyDeleted = true
    try {
      io.remove(copyPath)
    } catch {
      copyDeleted = false
    }
    return { status: 'ok', rows, copyDeleted }
  } catch (error) {
    let copyDeleted = true
    try {
      io.remove(copyPath)
    } catch {
      copyDeleted = false
    }
    const detail = error instanceof Error ? error.message : String(error)
    return { status: 'read-failed', detail, copyDeleted }
  }
}

/** The sentence the wizard shows for each outcome. Kept here so the three never collapse into one. */
export const describeHistoryResult = (result: HistoryImportResult): string => {
  switch (result.status) {
    case 'ok':
      return `导入了 ${result.rows.length} 条历史记录。`
    case 'source-missing':
      return '没有找到这个浏览器的历史记录。'
    case 'source-locked':
      return '这个浏览器正在使用历史记录文件，先关掉它再试。'
    case 'copy-failed':
      return '复制历史记录失败，可能是磁盘空间不足或没有权限。'
    case 'read-failed':
      return '复制成功但读不出来，历史记录的格式可能已经改变。'
  }
}
