/**
 * The address bar's suggestion list: what to show, in what order, and what Enter does with the highlighted row.
 *
 * Three sources meet here and they are not equal:
 *
 *   history   already in memory, arrives instantly, and is the better answer for a string the user has
 *             visited before - typing three letters of a known site must not offer a search first.
 *
 *   engine    arrives late, sometimes never, and can be wrong. It fills the rows history left empty and may
 *             never displace one: a late answer that reorders the list under the cursor is how people press
 *             Enter on the wrong thing.
 *
 *   the text  when no row is highlighted, Enter is the address bar's own rule (`normalizeUrl`), untouched.
 *
 * This file is pure so all of it is testable without React. The renderer cannot import from `src/main`
 * (tsconfig.web.json includes only `src/renderer/**` and `src/shared/**`), which is why the "worth asking"
 * predicate lives in `src/shared/search-suggest.ts` and the row shapes are declared here.
 */
import { SUGGESTION_LIMIT } from '../../shared/search-suggest'

/** What the history channel returns, narrowed to the fields a row needs. */
export interface HistoryLike {
  url: string
  title: string
}

export interface SuggestionRow {
  /** Stable across rebuilds, so React reuses the element instead of rebuilding the list under a keystroke. */
  key: string
  /** What the row reads as. */
  text: string
  /** What Enter puts in the address bar. */
  value: string
  kind: 'history' | 'search'
}

const keyOf = (value: string): string => value.trim().toLowerCase()

/**
 * Builds the visible rows.
 *
 * History first, engine after, and an engine row is dropped when history already answers the same string -
 * two rows that look alike and go to different places is the worst outcome, because the user cannot tell
 * which one they are choosing until after they choose.
 */
export const buildRows = (
  history: readonly HistoryLike[],
  engine: readonly string[],
  limit: number = SUGGESTION_LIMIT
): SuggestionRow[] => {
  if (limit <= 0) return []

  const rows: SuggestionRow[] = []
  const seen = new Set<string>()

  for (const entry of history) {
    if (rows.length >= limit) break
    const text = entry.title.trim() === '' ? entry.url : entry.title.trim()
    const key = keyOf(entry.url)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    // The title is registered too, not just the url. An engine phrase that matches the title is the same
    // string to the reader, and two rows reading "Rust" that go to different places cannot be told apart
    // until after the choice is made.
    seen.add(keyOf(text))
    rows.push({ key: `history:${key}`, text, value: entry.url, kind: 'history' })
  }

  for (const phrase of engine) {
    if (rows.length >= limit) break
    const text = phrase.trim()
    const key = keyOf(text)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    rows.push({ key: `search:${key}`, text, value: text, kind: 'search' })
  }

  return rows.slice(0, limit)
}

/**
 * Moves the highlight, wrapping at both ends.
 *
 * Wrapping matters: with the caret at the top of the list, ArrowUp is a request to get to the bottom, and a
 * list that ignores it reads as broken. `-1` means "no row highlighted", which is a real state - it is where
 * the user is before the first ArrowDown, and it is what Enter falls back to.
 */
export const nextIndex = (current: number, length: number, delta: 1 | -1): number => {
  if (length <= 0) return -1
  if (current < 0 || current >= length) return delta === 1 ? 0 : length - 1
  return (current + delta + length) % length
}

/**
 * What Enter should do, given the rows and the highlight.
 *
 * `null` means "the address bar's own rule": no row is highlighted, so the typed text is a URL or a search
 * and `normalizeUrl` decides. Returning the typed text here instead would duplicate that decision.
 */
export const enterTarget = (rows: readonly SuggestionRow[], index: number): string | null => {
  const row = rows[index]
  return row === undefined ? null : row.value
}

/**
 * Whether to show the list at all.
 *
 * Deliberately *not* gated on `worthSuggesting`: that rule is about the engine, and it says an address-like
 * string is not worth asking a search engine about. It says nothing about local history, where the opposite
 * is true - someone typing `github.co` is very likely going to `github.com`, which they have visited, and
 * hiding that row because the string looks like an address removes the most useful answer at the exact moment
 * it is most useful. The engine side is kept out of the request by the caller, not by hiding the list.
 */
export const shouldShowList = (address: string, rows: readonly SuggestionRow[]): boolean =>
  rows.length > 0 && address.trim() !== ''
