/**
 * The browser's history as `chrome.history` and `chrome.topSites` see it.
 *
 * Aster keeps a visit *log*; Chrome keeps one item per page with a count. The fold is the whole job
 * of this file, and the two decisions worth naming:
 *
 *   - A page's `lastVisitTime` is the latest of its visits, and `visitCount` is how many lines it
 *     has. A history tool that exported every line as its own item would report one page twelve
 *     times, which is what makes an exported history useless to merge.
 *   - `id` is derived from the url and decodes back to it. Chrome's ids are opaque; ours have to be
 *     reversible because the delete verbs are given an id, and the store is keyed by url.
 */
import type { Visit } from '../history-store'

export interface ChromeHistoryItem {
  id: string
  url: string
  title: string
  lastVisitTime: number
  visitCount: number
  typedCount: number
}

/** `h_` marks a history id; the base64url part is the url it names. */
export const historyId = (url: string): string => `h_${Buffer.from(url, 'utf8').toString('base64url')}`

export const urlOfHistoryId = (id: string): string | null => {
  if (!id.startsWith('h_')) return null
  try {
    const url = Buffer.from(id.slice(2), 'base64url').toString('utf8')
    return url === '' ? null : url
  } catch {
    return null
  }
}

const DAY = 24 * 60 * 60 * 1000

/** One item per url: the latest visit's title, the count of all of them, latest first. */
export const historyItems = (visits: readonly Visit[]): ChromeHistoryItem[] => {
  const byUrl = new Map<string, ChromeHistoryItem>()
  for (const visit of visits) {
    const existing = byUrl.get(visit.url)
    if (existing === undefined) {
      byUrl.set(visit.url, {
        id: historyId(visit.url),
        url: visit.url,
        title: visit.title,
        lastVisitTime: visit.visitedAt,
        visitCount: 1,
        typedCount: 0
      })
      continue
    }
    existing.visitCount += 1
    if (visit.visitedAt >= existing.lastVisitTime) {
      existing.lastVisitTime = visit.visitedAt
      existing.title = visit.title
    }
  }
  return [...byUrl.values()].sort((a, b) => b.lastVisitTime - a.lastVisitTime)
}

/**
 * chrome.history.search: pages whose title or address holds every word of `text` (any case; every
 * page for none), last visited from `startTime` (a day ago when omitted, as Chrome's default) to
 * `endTime`, latest first, at most `maxResults` (100 by default; 0 means all).
 */
export const searchHistory = (
  visits: readonly Visit[],
  query: { text?: string; startTime?: number; endTime?: number; maxResults?: number },
  now: number
): ChromeHistoryItem[] => {
  const words = (query.text ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const start = query.startTime ?? now - DAY
  const end = query.endTime ?? Number.POSITIVE_INFINITY
  const max = query.maxResults ?? 100
  const hits = historyItems(visits)
    .filter((item) => item.lastVisitTime >= start && item.lastVisitTime <= end)
    .filter((item) => {
      const text = `${item.title}\n${item.url}`.toLowerCase()
      return words.every((word) => text.includes(word))
    })
  return max > 0 ? hits.slice(0, max) : hits
}

/** chrome.history.getVisits: the page's visits, newest first (the log has them all). */
export const visitItems = (visits: readonly Visit[], url: string): Record<string, unknown>[] =>
  visits
    .filter((visit) => visit.url === url)
    .sort((a, b) => b.visitedAt - a.visitedAt)
    .map((visit) => ({
      id: historyId(visit.url),
      visitId: visit.id,
      visitTime: visit.visitedAt,
      referringVisitId: '0',
      transition: 'link',
      isLocal: true
    }))

/** chrome.topSites.get: the pages visited most, most first, latest breaking a tie. */
export const topSites = (visits: readonly Visit[], count = 10): Array<{ url: string; title: string }> =>
  historyItems(visits)
    .filter((item) => item.visitCount > 0)
    .sort((a, b) => b.visitCount - a.visitCount || b.lastVisitTime - a.lastVisitTime)
    .slice(0, Math.max(0, count))
    .map((item) => ({ url: item.url, title: item.title }))
