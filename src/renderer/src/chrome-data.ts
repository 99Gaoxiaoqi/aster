/**
 * Pure decisions for the topbar's page-scoped data.
 *
 * The hook below this boundary owns fetching and subscriptions. What it does with each answer is decided
 * here, without React: which bookmark write a click asks for, whether a typed address starts a new
 * suggestion request, and whether an answer belongs to the current request.
 */
import type { BookmarkEntry } from '../../shared/ipc'
import { worthSuggesting } from '../../shared/search-suggest'

/** The four bookmark facts the topbar always reads and writes together. */
export interface BookmarkRecord {
  url: string
  title: string
  addedAt: number
  index: number
}

/** The saved row for this page, or null when it is not in the library. */
export const bookmarkRecordFrom = (
  rows: readonly BookmarkEntry[],
  pageUrl: string
): BookmarkRecord | null => {
  const index = rows.findIndex((row) => row.url === pageUrl)
  const saved = index >= 0 ? rows[index] : undefined
  if (saved === undefined) return null
  return { url: pageUrl, title: saved.title, addedAt: saved.addedAt, index }
}

/** A click on the star removes the bookmark for this page, otherwise it adds one. */
export const decideBookmarkToggle = (
  bookmark: BookmarkRecord | null,
  pageUrl: string
): 'add' | 'remove' => (bookmark !== null && bookmark.url === pageUrl ? 'remove' : 'add')

/**
 * Whether submitting the title editor asks for a write.
 *
 * This is separate from the toggle: the star has no title to compare, so making it return `rename` would
 * mean adding a branch it could never take. An empty edit and the saved title both cost no request.
 */
export const decideBookmarkTitleWrite = (
  bookmark: BookmarkRecord | null,
  pageUrl: string,
  title: string
): 'rename' | 'skip' => {
  const clean = title.trim()
  if (clean === '') return 'skip'
  if (bookmark !== null && bookmark.url === pageUrl && clean === bookmark.title) return 'skip'
  return 'rename'
}

/**
 * Whether a changed address starts a new worthwhile suggestion request.
 *
 * Repeating the same text is not a new request, and text the search engine should not see is handled by
 * clearing the list rather than asking. The hook still advances the sequence on that branch, so an answer
 * already in flight for the previous text cannot land after the list was cleared.
 */
export const shouldRefetchSuggestions = (
  previousAddress: string | null,
  nextAddress: string
): boolean => previousAddress !== nextAddress && worthSuggesting(nextAddress.trim())

/** Whether an answer carrying `seq` lost the race to `current`. */
export const isStaleSeq = (seq: number, current: number): boolean => seq !== current
