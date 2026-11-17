/**
 * What each site's own search looks like, once we have watched it do one.
 *
 * A learned template is a fact about somebody else's page, so it can go stale in silence: the site changes its
 * form, and an entry that still looks valid sends every search to a 404. Two consequences shape this store:
 *
 *   Keyed by exact host. `example.com` and `www.example.com` are different pages with possibly different
 *   search forms; folding them would put one site's param on the other's url.
 *
 *   Re-validated on read, not only on write. A hand-edited file, an older version's format, or a template
 *   that lost its placeholder must not become a request. Anything that fails the check is dropped and counted,
 *   so a settings page can say "3 entries were discarded" instead of quietly searching the wrong place.
 *
 * Storage goes through `store-file`, like every other store here: a corrupt file is quarantined by copy rather
 * than renamed away, so the original is still there to look at.
 */
import { readJsonFile, writeJsonFileAtomic } from './store-file'

export interface StoredSearch {
  /** Absolute http(s) url containing `{searchTerms}`. */
  readonly url: string
  readonly param: string
  readonly source: 'form' | 'opensearch'
  /** ISO timestamp of when it was learned, so the interface can say how old it is. */
  readonly learnedAt: string
}

export interface SearchStoreState {
  /** host → template. One per host, because one site has one search box worth remembering. */
  readonly sites: Record<string, StoredSearch>
}

const PLACEHOLDER = '{searchTerms}'

/** A record read back from disk, or null when it cannot be trusted to produce a request. */
export const validateStoredSearch = (value: unknown): StoredSearch | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const url = typeof record.url === 'string' ? record.url.trim() : ''
  const param = typeof record.param === 'string' ? record.param.trim() : ''
  const source = record.source === 'opensearch' ? 'opensearch' : record.source === 'form' ? 'form' : null
  const learnedAt = typeof record.learnedAt === 'string' ? record.learnedAt : ''
  if (url === '' || !/^https?:\/\//i.test(url)) return null
  if (!url.includes(PLACEHOLDER)) return null
  if (param === '') return null
  if (source === null) return null
  // An unreadable date is not a reason to drop a usable template; it is a reason to say "unknown age".
  return { url, param, source, learnedAt }
}

/** `https://www.Example.com:443/a` → `www.example.com`. Lower case, no port, no path. */
export const hostKey = (url: string): string => {
  try {
    const parsed = new URL(url)
    return parsed.hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Read a whole state, keeping only entries that pass. The count of dropped entries is returned rather than
 * logged, because the caller has a surface and a log does not.
 */
export const sanitizeSearchState = (raw: unknown): { state: SearchStoreState; dropped: number } => {
  const root = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const source = typeof root.sites === 'object' && root.sites !== null ? (root.sites as Record<string, unknown>) : {}
  const sites: Record<string, StoredSearch> = {}
  let dropped = 0
  for (const [key, value] of Object.entries(source)) {
    const host = key.trim().toLowerCase()
    const entry = validateStoredSearch(value)
    if (host === '' || entry === null) {
      dropped += 1
      continue
    }
    sites[host] = entry
  }
  return { state: { sites }, dropped }
}

export class SiteSearchStore {
  private state: SearchStoreState = { sites: {} }
  private droppedAtLoad = 0

  constructor(private readonly file: string) {
    // The count has to come from the same pass that cleaned the data. Sanitising a second time here would
    // report zero drops for a file that lost entries, because the first pass already removed them - the
    // "a check that reads its own output" shape, and the reason `dropped()` is worth asserting.
    let dropped = 0
    const read = readJsonFile(
      this.file,
      (raw) => {
        const cleaned = sanitizeSearchState(raw)
        dropped = cleaned.dropped
        return cleaned.state
      },
      { sites: {} }
    )
    if (read.ok === 'missing') return
    this.state = read.value
    this.droppedAtLoad = dropped
  }

  /** How many entries were discarded when the file was read. Zero is the normal answer. */
  dropped(): number {
    return this.droppedAtLoad
  }

  get(url: string): StoredSearch | null {
    const host = hostKey(url)
    return host === '' ? null : this.state.sites[host] ?? null
  }

  all(): Array<{ host: string; search: StoredSearch }> {
    return Object.entries(this.state.sites)
      .map(([host, search]) => ({ host, search }))
      .sort((a, b) => a.host.localeCompare(b.host))
  }

  /** Store a template for the host of `pageUrl`, or refuse and say why. */
  remember(pageUrl: string, candidate: unknown): { ok: true; host: string } | { ok: false; invalid: string } {
    const host = hostKey(pageUrl)
    if (host === '') return { ok: false, invalid: '这个页面没有可用的域名' }
    const entry = validateStoredSearch(candidate)
    if (entry === null) return { ok: false, invalid: '学到的搜索模板不能用（地址必须 http(s) 且含 {searchTerms}）' }
    this.state = { sites: { ...this.state.sites, [host]: entry } }
    this.write()
    return { ok: true, host }
  }

  forget(host: string): boolean {
    const key = host.trim().toLowerCase()
    if (this.state.sites[key] === undefined) return false
    const sites = { ...this.state.sites }
    delete sites[key]
    this.state = { sites }
    this.write()
    return true
  }

  private write(): void {
    writeJsonFileAtomic(this.file, this.state)
  }
}
