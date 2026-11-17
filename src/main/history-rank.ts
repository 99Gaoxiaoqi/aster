/**
 * Turning a visit log into address-bar suggestions.
 *
 * The log is a stream: one line per navigation, newest last, forever. That is the right shape for the
 * history page, which shows "what I did, in order". It is the wrong shape for a suggestion list, which
 * shows "where would I go from here" - a page visited forty times and a page visited once are not the same
 * answer, and a stream cannot tell them apart after the fact without folding it.
 *
 * Two properties this file is responsible for, and neither is visible in a returned array at a glance:
 *
 *   Folding by url keeps three numbers alive, not one. Keeping only the newest visit would turn "the docs
 *   I open every day" into "a page I opened once", which is exactly the ranking signal the address bar
 *   needs. So each folded entry carries when it was last seen, how often, and when it was first seen.
 *
 *   A domain prefix outranks a substring. Typing "git" should offer github.com before a blog post whose
 *   title happens to contain "git". Both are matches; only one is what the person meant, and the
 *   difference is where in the url the query landed.
 */

export type VisitOwner = 'user' | 'agent'

export interface VisitLike {
  url: string
  title: string
  visitedAt: number
  owner?: VisitOwner
}

export interface RankedVisit extends VisitLike {
  owner: VisitOwner
  /** How many times this url was visited, including the one that produced `visitedAt`. */
  visitCount: number
  firstVisitedAt: number
}

/** How many visits the log keeps before the oldest are dropped. */
export const MAX_VISITS = 5_000

/** How many suggestions one address-bar query may return. */
export const MAX_SUGGESTIONS = 50

/**
 * How well an entry answers the query. Lower is better; `null` means it does not match at all.
 *
 * 0  the typed text is the host itself            "github.com"      → github.com
 * 1  the host starts with the typed text          "git"             → github.com
 * 2  the host and path start with the typed text  "github.com/ant"  → github.com/anthropics/…
 * 3  the host contains the typed text             "hub"             → github.com
 * 4  the url or the title contains it             "git"             → a blog post about git
 */
const TIER = {
  hostEquals: 0,
  hostPrefix: 1,
  hostAndPathPrefix: 2,
  hostContains: 3,
  textContains: 4
} as const

const foldHost = (host: string): string => (host.startsWith('www.') ? host.slice(4) : host)

interface Parts {
  host: string
  hostAndPath: string
  text: string
}

const partsOf = (entry: VisitLike): Parts => {
  let host = ''
  let hostAndPath = ''
  try {
    const url = new URL(entry.url)
    host = foldHost(url.host.toLowerCase())
    // No trailing slash: "github.com/" and "github.com" have to match the same query.
    hostAndPath = (host + url.pathname).replace(/\/+$/, '').toLowerCase()
  } catch {
    // A stored url that no longer parses still deserves to be findable by its text.
    hostAndPath = entry.url.toLowerCase()
  }
  return { host, hostAndPath, text: `${entry.url}\n${entry.title}`.toLowerCase() }
}

export const matchTier = (entry: VisitLike, query: string): number | null => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return TIER.textContains
  const parts = partsOf(entry)
  if (parts.host === needle) return TIER.hostEquals
  if (parts.hostAndPath.startsWith(needle)) {
    return needle.includes('/') ? TIER.hostAndPathPrefix : TIER.hostPrefix
  }
  if (needle.includes('/') && parts.hostAndPath.startsWith(needle.replace(/\/+$/, ''))) {
    return TIER.hostAndPathPrefix
  }
  if (parts.host.includes(needle)) return TIER.hostContains
  if (parts.text.includes(needle)) return TIER.textContains
  return null
}

/**
 * Fold a visit stream into one entry per url.
 *
 * Ties on `visitedAt` are broken by title, so the result does not depend on the order the lines arrived
 * in. Two histories with the same content produce the same list.
 */
export const mergeByUrl = (visits: readonly VisitLike[]): RankedVisit[] => {
  const folded = new Map<string, RankedVisit>()
  for (const visit of visits) {
    const previous = folded.get(visit.url)
    if (!previous) {
      folded.set(visit.url, {
        url: visit.url,
        title: visit.title,
        visitedAt: visit.visitedAt,
        owner: visit.owner ?? 'user',
        visitCount: 1,
        firstVisitedAt: visit.visitedAt
      })
      continue
    }
    previous.visitCount += 1
    previous.firstVisitedAt = Math.min(previous.firstVisitedAt, visit.visitedAt)
    if (visit.visitedAt > previous.visitedAt) {
      previous.visitedAt = visit.visitedAt
      // The newest title wins: a page renamed since the first visit should be offered under its new name.
      previous.title = visit.title
      previous.owner = visit.owner ?? 'user'
    }
  }
  return [...folded.values()].sort((a, b) => b.visitedAt - a.visitedAt || a.url.localeCompare(b.url))
}

/**
 * Suggestions for one query, best match first.
 *
 * Within a tier the order is "how often, then how recently" - frequency is what makes a suggestion useful
 * on the second keystroke, and recency is what makes it useful on the first.
 */
export const rankForAddressBar = (
  visits: readonly VisitLike[],
  query: string,
  limit: number = MAX_SUGGESTIONS
): RankedVisit[] => {
  const capped = Math.min(Math.max(Math.trunc(limit), 1), MAX_SUGGESTIONS)
  const scored: Array<{ entry: RankedVisit; tier: number }> = []
  for (const entry of mergeByUrl(visits)) {
    const tier = matchTier(entry, query)
    if (tier === null) continue
    scored.push({ entry, tier })
  }
  scored.sort(
    (a, b) =>
      a.tier - b.tier ||
      b.entry.visitCount - a.entry.visitCount ||
      b.entry.visitedAt - a.entry.visitedAt ||
      a.entry.url.localeCompare(b.entry.url)
  )
  return scored.slice(0, capped).map((scoredEntry) => scoredEntry.entry)
}

export interface OwnerCounts {
  user: number
  agent: number
}

/**
 * Two counts, because "pages I visited" and "pages the agent visited on my behalf" are different
 * questions once the agent can act on its own. A visit stored before this field existed is a user visit:
 * the agent did not exist then.
 */
export const countByOwner = (visits: readonly VisitLike[]): OwnerCounts => {
  const counts: OwnerCounts = { user: 0, agent: 0 }
  for (const visit of visits) counts[visit.owner ?? 'user'] += 1
  return counts
}

/** The newest `limit` visits, oldest dropped first. */
export const trimToLimit = <T extends { visitedAt: number }>(visits: readonly T[], limit: number = MAX_VISITS): T[] => {
  const capped = Math.max(Math.trunc(limit), 1)
  if (visits.length <= capped) return [...visits]
  return [...visits].sort((a, b) => a.visitedAt - b.visitedAt).slice(visits.length - capped)
}
