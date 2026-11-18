/**
 * The part of search suggestions both sides need.
 *
 * It lives in `src/shared` because of a boundary, not a preference: `tsconfig.web.json` includes
 * `src/renderer/**` and `src/shared/**` only, so the address bar cannot import anything under `src/main`.
 * The renderer must decide whether to ask; the main process must decide whether to fetch. Two copies of that
 * rule would drift, and the drift would be invisible - the renderer asking about strings the main process
 * refuses to search, or the reverse.
 */

/** Six is what fits above the address row without covering the page. */
export const SUGGESTION_LIMIT = 6

/** Below this, an engine returns vocabulary rather than intent. */
export const MIN_QUERY_LENGTH = 2

/**
 * Whether this input deserves an engine request at all.
 *
 * Mirrors the address bar's own rule (`normalizeUrl` in browser-manager): anything that already reads as an
 * address is not a search. Keeping the two in step matters - if this said yes where `normalizeUrl` says yes,
 * the user would get suggestions for a string that Enter will not search.
 */
export const worthSuggesting = (input: string): boolean => {
  const value = input.trim()
  if (value.length < MIN_QUERY_LENGTH) return false
  if (/^(https?|aster|file|about):/i.test(value)) return false
  if (/^localhost(:\d+)?(\/|$)/i.test(value)) return false
  if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(:\d+)?(\/|$)/i.test(value)) return false
  return true
}
