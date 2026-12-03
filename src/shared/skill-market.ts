/**
 * The skills market's data model: what a market index is, what one entry may say, and the version
 * comparison that decides whether an installed copy is stale, current, or edited by its owner.
 *
 * The index is fetched from a URL the person configures. Aster does not ship a repository of its own:
 * with no URL there is no market, which is the honest default for an app whose clean-room rule is that
 * it does not borrow another product's catalogue. The format below is the contract a publisher writes
 * against.
 *
 * ## The index format
 *
 * ```json
 * {
 *   "version": 1,
 *   "generated": "2026-12-01T00:00:00Z",
 *   "skills": [
 *     {
 *       "id": "daily-news-digest",
 *       "name": "Daily news digest",
 *       "description": "Collect the front page and summarise it.",
 *       "version": "1.2.0",
 *       "sites": ["news.example.com"],
 *       "icon": "data:image/png;base64,…",
 *       "source": "https://example.com/skills/daily-news-digest",
 *       "instructions": "# Daily news digest\n…"
 *     }
 *   ]
 * }
 * ```
 *
 * A bare array of entries is accepted too, because a hand-written index is exactly what somebody will
 * test the setting with. Anything malformed is dropped per entry and reported as a problem rather than
 * failing the whole fetch: one bad skill must not make the market look offline.
 */
import { normaliseSite } from './skill-file'

/** Bounds. A skill is a page or two of writing; an index is a few hundred of them. */
export const MARKET_MAX_SKILL_BYTES = 128 * 1024
export const MARKET_MAX_INDEX_BYTES = 2 * 1024 * 1024
export const MARKET_MAX_SKILLS = 500

export interface MarketSkill {
  id: string
  name: string
  description: string
  /** Hosts the skill is for; empty means it is a general task skill. */
  sites: string[]
  /** A small data URL carried by the index, shown with the entry and kept after adding. */
  icon?: string
  version: string
  /** The entry's page, for "where this came from". */
  source?: string
  instructions: string
}

export interface ParsedMarketIndex {
  skills: MarketSkill[]
  /** Per-entry reasons, with the index of the entry they describe. Empty is the normal case. */
  problems: string[]
}

/** A folder-safe id: letters, digits, `-`, `_`, `.`, not starting with a dot, at most 64. */
export const isMarketId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value) && !value.startsWith('.')

/** `Daily HN digest` → `daily-hn-digest`; a non-Latin name keeps its characters, which the id rule allows. */
export const marketIdFromName = (name: string): string => {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug.slice(0, 64) || 'skill'
}

const readSites = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return []
  const sites: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const site = normaliseSite(entry)
    if (site !== '' && !sites.includes(site)) sites.push(site)
  }
  return sites
}

/** A version is compared segment by segment; `1.2` and `1.2.0` are the same version. */
export const compareVersions = (left: string, right: string): number => {
  const a = left.trim().split(/[.+-]/).filter((part) => part !== '')
  const b = right.trim().split(/[.+-]/).filter((part) => part !== '')
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    // A missing segment is zero: 1.2 and 1.2.0 are the same version, not one older than the other.
    const one = a[index] ?? '0'
    const two = b[index] ?? '0'
    const oneNumber = Number(one)
    const twoNumber = Number(two)
    if (Number.isFinite(oneNumber) && Number.isFinite(twoNumber)) {
      if (oneNumber !== twoNumber) return oneNumber < twoNumber ? -1 : 1
      continue
    }
    const result = one.localeCompare(two)
    if (result !== 0) return result < 0 ? -1 : 1
  }
  return 0
}

/**
 * What an installed entry is to this user, given the file on disk.
 *
 * `modified` is the only fact the version alone cannot answer: a skill the person edited is theirs, and
 * overwriting it because the publisher bumped a number is the failure this branch exists to prevent.
 */
export type MarketEntryState = 'add' | 'added' | 'update' | 'confirm'

export const marketEntryState = (input: {
  installed: boolean
  localVersion: string
  marketVersion: string
  modified: boolean
}): MarketEntryState => {
  if (!input.installed) return 'add'
  const relation = compareVersions(input.marketVersion, input.localVersion)
  if (relation <= 0) return 'added'
  return input.modified ? 'confirm' : 'update'
}

/** The Skills page's market search: every word typed is in the name, description, sites or id. */
export const marketMatches = (skill: Pick<MarketSkill, 'id' | 'name' | 'description' | 'sites'>, query: string): boolean => {
  const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word !== '')
  if (words.length === 0) return true
  const haystack = `${skill.name} ${skill.description} ${skill.sites.join(' ')} ${skill.id}`.toLowerCase()
  return words.every((word) => haystack.includes(word))
}

/** Parses one entry. Null when it is not usable, with the reason in `problem`. */
const readEntry = (raw: unknown, index: number): { skill: MarketSkill } | { problem: string } => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { problem: `entry ${index + 1}: not an object` }
  }
  const record = raw as Record<string, unknown>
  const name = typeof record.name === 'string' ? record.name.trim() : ''
  if (name === '') return { problem: `entry ${index + 1}: no name` }
  const rawInstructions = record.instructions ?? record.content ?? record.body
  const instructions = typeof rawInstructions === 'string' ? rawInstructions : ''
  if (instructions.trim() === '') return { problem: `entry ${index + 1}: no instructions` }
  if (new TextEncoder().encode(instructions).length > MARKET_MAX_SKILL_BYTES) {
    return { problem: `entry ${index + 1}: instructions are too large` }
  }
  const id = isMarketId(record.id) ? record.id : marketIdFromName(name)
  const version = typeof record.version === 'string' && record.version.trim() !== '' ? record.version.trim() : '0'
  const icon =
    typeof record.icon === 'string' && /^data:image\/[a-z+]+;base64,/.test(record.icon) && record.icon.length <= 64 * 1024
      ? record.icon
      : undefined
  return {
    skill: {
      id,
      name,
      description: typeof record.description === 'string' ? record.description.trim() : '',
      sites: readSites(record.sites),
      ...(icon === undefined ? {} : { icon }),
      version,
      ...(typeof record.source === 'string' && record.source.trim() !== '' ? { source: record.source.trim() } : {}),
      instructions
    }
  }
}

/** Parses an index. Never throws: a broken index is an empty market with problems to show. */
export const parseMarketIndex = (raw: unknown): ParsedMarketIndex => {
  const source = Array.isArray(raw) ? raw : (raw as { skills?: unknown } | null)?.skills
  if (!Array.isArray(source)) return { skills: [], problems: ['the index has no skills array'] }
  const skills: MarketSkill[] = []
  const problems: string[] = []
  const seen = new Set<string>()
  for (let index = 0; index < source.length && skills.length < MARKET_MAX_SKILLS; index += 1) {
    const read = readEntry(source[index], index)
    if ('problem' in read) {
      problems.push(read.problem)
      continue
    }
    if (seen.has(read.skill.id)) {
      problems.push(`entry ${index + 1}: duplicate id ${read.skill.id}`)
      continue
    }
    seen.add(read.skill.id)
    skills.push(read.skill)
  }
  if (source.length > MARKET_MAX_SKILLS) problems.push(`only the first ${MARKET_MAX_SKILLS} entries were kept`)
  return { skills, problems }
}

/** The settings row's own view of the market, which is also what the page draws. */
export interface MarketEntry {
  id: string
  name: string
  description: string
  sites: string[]
  icon?: string
  version: string
  source?: string
  instructions: string
  state: MarketEntryState
  /** The name of the local file, when one exists. */
  localName?: string
  /** The version that was written locally; absent when the skill is not installed. */
  localVersion?: string
}

export interface MarketView {
  /** False when no URL is configured: the market tab says how to open it. */
  enabled: boolean
  url: string
  /** When the cached index was fetched, or null when there has never been a successful fetch. */
  fetchedAt: number | null
  /** A fetch failure, kept beside the cached entries so the page can still show them. */
  error: string | null
  entries: MarketEntry[]
  /** Problems found while parsing individual entries. */
  problems: string[]
}
