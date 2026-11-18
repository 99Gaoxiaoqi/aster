/**
 * History rows for the command palette.
 *
 * Why the palette and not the address bar: a list under the address bar is a layout change, and the
 * appearance is frozen. The palette already renders rows with the same classes, so a third kind of row costs
 * no new pixels - and it removes the worse alternative, which is an IPC channel with a handler, a preload
 * method and no consumer. That state looks wired to every check we have and does nothing for anyone.
 *
 * Two rules live here rather than in the component, because both of them are worth a test:
 *
 *   Short queries ask nobody. `suggest()` costs about 10ms against a full 5000-visit log; calling it for
 *   "g" spends that on a list nobody can use, and the first character is the one typed in every session.
 *
 *   History ranks below tabs. Someone who typed half a page title wants the tab they already have, not a
 *   page they visited last week with the same word in it.
 */

export interface RankedVisitLike {
  readonly url: string
  readonly title: string
  readonly visitCount: number
  readonly visitedAt: number
}

export interface HistoryRow {
  readonly kind: 'history'
  readonly id: string
  readonly url: string
  readonly label: string
  readonly detail: string
}

/** Below this many characters, asking the history store is not worth the ten milliseconds. */
export const MIN_QUERY = 2

/** How many history rows one palette session may add. Three is enough to pick from and short enough to scan. */
export const HISTORY_ROWS = 3

/**
 * Whether a query is worth asking the history store about.
 *
 * Whitespace does not count: a space is a character the person typed while reaching for the next word, and a
 * query of two spaces would pass a length check while meaning nothing.
 */
export const worthAsking = (query: string): boolean => query.trim().length >= MIN_QUERY

/**
 * The label and the detail for one visit.
 *
 * A page with no title gets its host as the label rather than an empty row: an empty line in a list reads as
 * a rendering bug, and a bare url is wider than the row can show. The detail is the url with the scheme
 * removed, which is what distinguishes two pages of the same site.
 */
export const historyRow = (
  visit: RankedVisitLike,
  t: (key: string, params?: Record<string, string | number>) => string
): HistoryRow => {
  const withoutScheme = visit.url.replace(/^[a-z]+:\/\//i, '')
  const title = visit.title.trim()
  const host = withoutScheme.split('/')[0] ?? withoutScheme
  return {
    kind: 'history',
    id: `history-${visit.url}`,
    url: visit.url,
    label: title === '' ? host : title,
    // The visit count is shown only when it says something: "1 visit" on every row is noise that pushes the
    // url, which is the part people compare, out of view.
    detail:
      visit.visitCount > 1
        ? `${withoutScheme} · ${t('palette.visitCount', { count: visit.visitCount })}`
        : withoutScheme
  }
}

/** The rows for a result list, capped. Order is the store's: it already ranked them. */
export const historyRows = (
  visits: readonly RankedVisitLike[],
  t: (key: string, params?: Record<string, string | number>) => string,
  limit: number = HISTORY_ROWS
): HistoryRow[] =>
  visits.slice(0, Math.max(0, limit)).map((visit) => historyRow(visit, t))

/**
 * The whole list, in the order the palette shows it: tabs, then history, then commands.
 *
 * Kept generic over the other two kinds so this file does not need to import the palette's types: the
 * component passes its own rows in and gets them back, and the ordering decision is testable on its own.
 */
export const orderResults = <T extends { kind: string }, H extends { kind: 'history' }>(
  tabs: readonly T[],
  history: readonly H[],
  actions: readonly T[]
): Array<T | H> => [...tabs, ...history, ...actions]
