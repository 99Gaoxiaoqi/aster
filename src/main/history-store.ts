import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface Visit {
  id: string
  title: string
  url: string
  visitedAt: number
}

export interface VisitInput {
  title: string
  url: string
}

interface StoredVisit extends Visit {
  kind: 'visit'
}

/** Local browsing history with deliberately small read and mutation operations. */
export class HistoryStore {
  constructor(private readonly file: string) {}

  append(input: VisitInput): void {
    const visit: StoredVisit = {
      id: crypto.randomUUID(),
      title: input.title.slice(0, 500),
      url: input.url.slice(0, 4_000),
      visitedAt: Date.now(),
      kind: 'visit'
    }
    mkdirSync(dirname(this.file), { recursive: true })
    appendFileSync(this.file, `${JSON.stringify(visit)}\n`, { encoding: 'utf8' })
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

  count(): number {
    return this.lines().reduce((total, line) => total + (parseVisit(line) ? 1 : 0), 0)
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
    if (found) this.writeLines(kept)
    return found
  }

  clear(): void {
    this.writeLines([])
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
      visitedAt: typeof parsed.visitedAt === 'number' ? parsed.visitedAt : 0
    }
  } catch {
    return null
  }
}
