/**
 * The address-bar suggestion IPC family: one channel, and no state at all.
 *
 * Owns: `aster:suggest:query`. The timeout and the fetch live in `search-suggestions.ts`; this file is
 * the IPC edge, so it takes no dependency object - a family whose door is empty says so by having none.
 *
 * Why it answers `[]` instead of throwing: the address bar shows local results first, and a suggestion
 * service that is slow or down must not turn into an error on that line.
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { worthSuggesting } from '../../shared/search-suggest'
import { SUGGESTION_TIMEOUT_MS, fetchSuggestions } from '../search-suggestions'

export function registerSuggestIpc(): void {
handleIpc('aster:suggest:query', ['shell'], async (_event, query: string) => {
  if (typeof query !== 'string' || !worthSuggesting(query)) return []
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SUGGESTION_TIMEOUT_MS)
  try {
    const asFetchLike = fetch as unknown as Parameters<typeof fetchSuggestions>[0]
    return await fetchSuggestions(asFetchLike, query, { signal: controller.signal })
  } catch {
    // A failed suggestion is indistinguishable from no suggestion on this surface, and that is the point:
    // the address bar has its own results to show.
    return []
  } finally {
    clearTimeout(timer)
  }
})
}
