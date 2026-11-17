/**
 * Which activity rows a page should show, and nothing else.
 *
 * Kept separate from `activity-page.ts` on purpose: that file renders html and belongs to whoever owns the
 * page, while this is the one decision inside it that can be wrong without looking wrong. A page that
 * filters everything away looks exactly like a log with nothing in it, so the rule lives where a test can
 * call it directly.
 *
 * Two properties, both about not losing rows silently:
 *
 *   An unknown kind is *no filter*, not *no results*. `?kind=tools` (a typo, or an old bookmark) must fall
 *   back to showing everything; treating it as an empty set turns a typo into "nothing happened today".
 *
 *   An empty query is no filter, including whitespace only. Trimming happens here so the caller does not
 *   have to remember whether `"   "` means "search for spaces".
 */

import type { ActivityEntry, ActivityKind } from './activity-log'

export const ACTIVITY_KINDS: readonly ActivityKind[] = ['tool', 'navigate', 'permission', 'download']

/**
 * How many recent entries the page renders. Separate from how many exist: a page that reads one window and
 * then reports its size as the total is using a word it has not earned (500 entries stored, 300 read).
 */
export const ACTIVITY_WINDOW = 300

export interface ActivityFilter {
  /** Any string; only a known kind narrows the list. */
  readonly kind?: string
  /** Case-insensitive substring of label and detail. */
  readonly query?: string
}

/**
 * The kind and query a filter really means.
 *
 * `kind` comes back as `null` for "every kind", which is the state the page's `全部` link represents.
 */
export const normaliseFilter = (filter: ActivityFilter): { kind: ActivityKind | null; query: string } => {
  const kind = ACTIVITY_KINDS.find((value) => value === filter.kind) ?? null
  return { kind, query: (filter.query ?? '').trim() }
}

/**
 * The entries to show.
 *
 * The query is matched against label and detail only: matching the timestamp would make a search for a
 * number look arbitrary, and matching the kind would duplicate the other filter.
 */
export const filterActivity = (
  entries: readonly ActivityEntry[],
  filter: ActivityFilter
): ActivityEntry[] => {
  const { kind, query } = normaliseFilter(filter)
  const needle = query.toLowerCase()
  return entries.filter((entry) => {
    if (kind !== null && entry.kind !== kind) return false
    if (needle === '') return true
    return `${entry.label} ${entry.detail ?? ''}`.toLowerCase().includes(needle)
  })
}
