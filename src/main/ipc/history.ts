/**
 * The history IPC family: two channels that answer two different questions about the same store.
 *
 * Owns: `aster:history:*` - list (the page's stream) and suggest (the address bar's ranking).
 *
 *   A separate channel from `list`, because the two questions are different: the history page shows the
 *   stream (one line per visit, in order), and the address bar shows one row per url ranked by how often
 *   and how recently it was visited. Folding the stream in the page would hide repeat visits, and ranking
 *   in the address bar without folding puts the same site on ten lines.
 *
 * Does not own: the merge that `list` returns (`historyListRows` - imported visits were appended to
 * their own file and the store never reads it), the ranking in `suggest` (the store's), or which
 * profile's stores are current (`currentStores`, which resolves it per call).
 *
 * Why these two fields come through the door: both are functions of the composition root's session
 * state - `currentStores` closes over the active profile, and `historyListRows` reads the profile's
 * files - so a copy here would be a second source of truth.
 *
 * Registration: called from inside `registerIpc()` where these two handlers used to sit, in the same
 * synchronous stretch as the first page load. They were 60 lines apart in the root; the comment that
 * explains why they are two channels travelled with them.
 */

import { handleIpc } from '../ipc-handle'

import type { BookmarkStore } from '../bookmark-store'
import type { HistoryListRow } from '../history-import'

/** The slice of the root's `ProfileStores` this family reads. */
interface StoresSlice {
  bookmarks: BookmarkStore
  history: { suggest(options: { query?: string; limit?: number }): unknown }
}

export interface HistoryIpcDeps {
  /** The active profile's stores, resolved per call. */
  currentStores: () => StoresSlice
  /** The display merge: the store's stream plus imported visits, with the problems it found. */
  historyListRows: (options: { query?: string; limit?: number }) => {
    rows: HistoryListRow[]
    total: number
    problems: readonly string[]
  }
}

export function registerHistoryIpc(deps: HistoryIpcDeps): void {
handleIpc('aster:history:list', ['shell'], (_event, options: { query?: string; limit?: number } = {}) => {
  // The display merge, not the store's stream: imported visits were appended to their own file and the store
  // never reads it. `suggest` below stays on the raw store - see the note on `historyListRows`.
  return deps.historyListRows(options).rows
})
handleIpc('aster:history:suggest', ['shell'], (_event, options: { query?: string; limit?: number } = {}) => {
  return deps.currentStores().history.suggest(options)
})
}
