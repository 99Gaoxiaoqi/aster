import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { MAX_VISITS, type OwnerCounts, type RankedVisit, type VisitOwner, countByOwner, rankForAddressBar } from './history-rank'

export interface Visit {
  id: string
  title: string
  url: string
  visitedAt: number
  /** Absent on every line written before the agent could navigate on its own; read as `user`. */
  owner?: VisitOwner
}

export interface VisitInput {
  title: string
  url: string
  owner?: VisitOwner
}

interface StoredVisit extends Visit {
  kind: 'visit'
}

/** Local browsing history with deliberately small read and mutation operations. */
export class HistoryStore {
  constructor(private readonly file: string) {}

  /**
   * Parsed visits, kept between keystrokes.
   *
   * `suggest()` is called once per typed character. Reading and parsing the whole file each time costs
   * about 14 ms of the 26 ms a query takes at the 5000-visit cap, and every keystroke pays it again. The
   * cache is invalidated by every mutation below, so it can never be older than the file.
   */
  private cachedVisits: Visit[] | null = null

  append(input: VisitInput): void {
    const visit: StoredVisit = {
      id: crypto.randomUUID(),
      title: input.title.slice(0, 500),
      url: input.url.slice(0, 4_000),
      visitedAt: Date.now(),
      kind: 'visit',
      owner: input.owner ?? 'user'
    }
    mkdirSync(dirname(this.file), { recursive: true })
    appendFileSync(this.file, `${JSON.stringify(visit)}\n`, { encoding: 'utf8' })
    this.cachedVisits = null
    this.pruneToLimit()
  }

  list(options: { query?: string; limit?: number } = {}): Visit[] {
    const query = options.query?.trim().toLowerCase()
    const limit = Math.min(Math.max(options.limit ?? 500, 1), 1_000)
    const visits: Visit[] = []
    const lines = this.lines()
    for (let index = lines.length - 1; index >= 0 && visits.length < limit; index--) {
      const visit = parseVisit(lines[index] ?? '')
      if (!visit) continue
      if (!query || visit.title.toLowerCase().includes(query) || visit.url.toLowerCase().includes(query)) {
        visits.push(visit)
      }
    }
    return visits
  }

  /**
   * Every visit the log holds, oldest first.
   *
   * `list()` is capped because it feeds a page; an export (chrome.history's own reads) is not a page and
   * must not silently stop at a thousand lines.
   */
  all(): Visit[] {
    return this.visits().map((visit) => ({ ...visit }))
  }

  /**
   * Remove every visit `match` accepts; the number removed is the answer, because "delete this url"
   * on a url visited once and on one visited fifty times are different outcomes a caller may show.
   */
  removeWhere(match: (visit: Visit) => boolean): number {
    const lines = this.lines()
    const kept: string[] = []
    let removed = 0
    for (const line of lines) {
      const visit = parseVisit(line)
      if (visit !== null && match(visit)) {
        removed += 1
        continue
      }
      kept.push(line)
    }
    if (removed > 0) {
      this.writeLines(kept)
      this.cachedVisits = null
    }
    return removed
  }

  count(): number {
    return this.lines().reduce((total, line) => total + (parseVisit(line) ? 1 : 0), 0)
  }

  /**
   * Suggestions for the address bar. Folds the stream by url and puts a domain prefix above a mere
   * substring match; `list()` keeps the raw stream because the history page shows what happened, in order.
   */
  suggest(options: { query?: string; limit?: number } = {}): RankedVisit[] {
    return rankForAddressBar(this.visits(), options.query ?? '', options.limit)
  }

  /** "Pages I visited" and "pages the agent visited" are two numbers, not one. */
  counts(): OwnerCounts {
    return countByOwner(this.visits())
  }

  private visits(): Visit[] {
    if (this.cachedVisits !== null) return this.cachedVisits
    const visits: Visit[] = []
    for (const line of this.lines()) {
      const visit = parseVisit(line)
      if (visit) visits.push(visit)
    }
    this.cachedVisits = visits
    return visits
  }

  /**
   * The log used to grow forever. One rewrite when the cap is crossed keeps the file append-only in the
   * common case and bounded in the bad one.
   */
  private pruneToLimit(): void {
    const lines = this.lines()
    if (lines.length <= MAX_VISITS) return
    this.writeLines(lines.slice(lines.length - MAX_VISITS))
  }

  delete(id: string): boolean {
    const lines = this.lines()
    const kept: string[] = []
    let found = false
    for (const line of lines) {
      const visit = parseVisit(line)
      if (visit?.id === id) {
        found = true
        continue
      }
      kept.push(line)
    }
    if (found) {
      this.writeLines(kept)
      this.cachedVisits = null
    }
    return found
  }

  clear(): void {
    this.writeLines([])
    this.cachedVisits = null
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

function parseVisit(line: string): Visit | null {
  try {
    const parsed = JSON.parse(line) as Partial<StoredVisit>
    if (parsed.kind !== 'visit' || typeof parsed.url !== 'string') return null
    return {
      id: typeof parsed.id === 'string' ? parsed.id : crypto.randomUUID(),
      title: typeof parsed.title === 'string' ? parsed.title : parsed.url,
      url: parsed.url,
      visitedAt: typeof parsed.visitedAt === 'number' ? parsed.visitedAt : 0,
      ...(parsed.owner === 'agent' ? { owner: 'agent' as const } : {})
    }
  } catch {
    return null
  }
}
