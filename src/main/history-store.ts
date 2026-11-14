import { existsSync, mkdirSync, appendFileSync, readFileSync } from 'node:fs'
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

/** Append-only local browsing history. Query support remains deliberately small. */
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
    if (!existsSync(this.file)) return []
    const lines = readFileSync(this.file, 'utf8').split('\n').filter(Boolean)
    const query = options.query?.trim().toLowerCase()
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 1_000)
    const visits: Visit[] = []
    for (let index = lines.length - 1; index >= 0 && visits.length < limit; index--) {
      try {
        const parsed = JSON.parse(lines[index] ?? 'null') as Partial<StoredVisit>
        if (parsed.kind !== 'visit' || typeof parsed.url !== 'string') continue
        const visit: Visit = {
          id: typeof parsed.id === 'string' ? parsed.id : crypto.randomUUID(),
          title: typeof parsed.title === 'string' ? parsed.title : parsed.url,
          url: parsed.url,
          visitedAt: typeof parsed.visitedAt === 'number' ? parsed.visitedAt : 0
        }
        if (!query || visit.title.toLowerCase().includes(query) || visit.url.toLowerCase().includes(query)) {
          visits.push(visit)
        }
      } catch {
        // Skip damaged lines without making the rest unreadable.
      }
    }
    return visits
  }
}
