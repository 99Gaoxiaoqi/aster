/**
 * The activity log: what the browser did, in the order it did it.
 *
 * Four kinds only, because those are the four things the main process already knows and the person
 * using the browser cannot see: an agent tool call, a navigation, a permission decision, a download.
 * Anything else belongs in a store of its own; a fifth kind here would be a wish, not an event.
 *
 * Two rules decide the shape of a stored entry, and both are about what a log must not become:
 *
 *   No query strings and no fragments. `https://example.com/login?token=abc` is a credential that
 *   happens to look like a URL, and a log is the one file that gets copied into bug reports. The entry
 *   keeps the origin and the path - enough to answer "where did it go", not enough to replay it.
 *
 *   No page text. A tool call stores its name and a short detail string the caller writes; the page's
 *   content is never part of an event, because a log that grows with page text becomes a second copy of
 *   every page the user visited.
 *
 * Nothing here imports Electron: the log has to be testable without a window, and every rule above is
 * a pure function of its input.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export type ActivityKind = 'tool' | 'navigate' | 'permission' | 'download'

export interface ActivityEntry {
  readonly at: number
  readonly kind: ActivityKind
  readonly label: string
  readonly detail?: string
  readonly ok: boolean
}

export interface ActivityInput {
  readonly kind: ActivityKind
  readonly label: string
  readonly detail?: string
  readonly ok?: boolean
  readonly at?: number
}

const KINDS: readonly ActivityKind[] = ['tool', 'navigate', 'permission', 'download']

/** A label is a tool name or a short sentence; 120 is longer than any of them and short enough to scan. */
const MAX_LABEL = 120

/** Detail is one line of context. `ok` and `at` carry the rest. */
const MAX_DETAIL = 200

/** One file, append-mostly, capped so a long session cannot grow it without bound. */
export const MAX_ENTRIES = 500

/**
 * The part of a URL that may be stored: origin and path.
 *
 * Only http(s) is accepted. `aster://` pages are the browser's own UI and `javascript:` is code, so
 * neither is an activity anyone needs to read back; both return an empty string, which callers treat as
 * "no url to record".
 */
export const scrubUrl = (url: string): string => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return ''
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
  // `origin` drops credentials, query and fragment in one step; pathname keeps the shape of the visit.
  return `${parsed.origin}${parsed.pathname}`
}

/**
 * A storable entry, or `null` when the input cannot describe an event.
 *
 * Rejecting is deliberate: an entry with an unknown kind or an empty label is a row nobody can act on,
 * and a log of unactionable rows is worse than a shorter log.
 */
export const normalizeEntry = (input: ActivityInput, now = Date.now()): ActivityEntry | null => {
  if (!KINDS.includes(input.kind)) return null
  const label = input.label.trim().slice(0, MAX_LABEL)
  if (label === '') return null
  const detail = input.detail?.trim().slice(0, MAX_DETAIL)
  const at = Number.isFinite(input.at) ? (input.at as number) : now
  return detail === undefined || detail === ''
    ? { at, kind: input.kind, label, ok: input.ok !== false }
    : { at, kind: input.kind, label, detail, ok: input.ok !== false }
}

/**
 * Append-only log on disk, newest last.
 *
 * Malformed lines are dropped on read rather than repaired: an entry invented from a half-written line
 * would claim something happened that nobody can trace back to a real event.
 */
export class ActivityLog {
  constructor(
    private readonly file: string,
    private readonly clock: () => number = Date.now
  ) {}

  /** Returns the stored entry, or `null` when the input was not an event worth recording. */
  append(input: ActivityInput): ActivityEntry | null {
    const entry = normalizeEntry(input, this.clock())
    if (!entry) return null
    mkdirSync(dirname(this.file), { recursive: true })
    appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { encoding: 'utf8' })
    this.prune()
    return entry
  }

  /** Newest first, which is the order the panel reads them in. */
  list(limit = 200): ActivityEntry[] {
    const capped = Math.min(Math.max(Math.trunc(limit), 1), MAX_ENTRIES)
    const entries = this.lines()
      .map(parseEntry)
      .filter((entry): entry is ActivityEntry => entry !== null)
    return entries.slice(-capped).reverse()
  }

  clear(): void {
    this.writeLines([])
  }

  /** Trims the file to the newest `MAX_ENTRIES` lines once it grows past that. */
  private prune(): void {
    const lines = this.lines()
    if (lines.length <= MAX_ENTRIES) return
    this.writeLines(lines.slice(-MAX_ENTRIES))
  }

  private lines(): string[] {
    if (!existsSync(this.file)) return []
    return readFileSync(this.file, 'utf8').split('\n').filter(Boolean)
  }

  private writeLines(lines: string[]): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${process.pid}.tmp`
    writeFileSync(temporary, lines.length > 0 ? `${lines.join('\n')}\n` : '', { mode: 0o600 })
    try {
      renameSync(temporary, this.file)
    } catch (error) {
      unlinkSync(temporary)
      throw error
    }
  }
}

const parseEntry = (line: string): ActivityEntry | null => {
  try {
    const parsed = JSON.parse(line) as Partial<ActivityEntry>
    if (typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)) return null
    if (typeof parsed.label !== 'string' || parsed.label === '') return null
    if (!KINDS.includes(parsed.kind as ActivityKind)) return null
    if (typeof parsed.ok !== 'boolean') return null
    return typeof parsed.detail === 'string'
      ? { at: parsed.at, kind: parsed.kind as ActivityKind, label: parsed.label, detail: parsed.detail, ok: parsed.ok }
      : { at: parsed.at, kind: parsed.kind as ActivityKind, label: parsed.label, ok: parsed.ok }
  } catch {
    return null
  }
}
