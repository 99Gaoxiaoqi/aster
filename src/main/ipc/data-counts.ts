/**
 * The data IPC family, part 1 of 3: what Settings › Data shows before anything is cleared.
 *
 * Owns: `aster:data:counts` and nothing else. The `aster:data:` prefix covers three different
 * questions - a read (`counts`), a write (`clear`), and an undo (`undoClear`) - and they live in three
 * files for that reason. This one is the read.
 *
 * What it reads, and why each source is the only place that answer exists:
 *   history   the profile's own store (`currentStores().history.count()`)
 *   activity  the activity store, capped at the same length the page lists
 *   cookies   Electron's session - the only place a cookie count exists
 *   cache     Electron's session - the only place a cache size exists
 *
 * A count of 0 has to mean "there was nothing", which is why this never estimates.
 *
 * A failed read answers 0, not a throw: a count is a hint about cost, and a session that cannot be
 * asked should not take the whole Data page down with it. `megabytes` is a leaf import.
 *
 * Why these four fields come through the door: `profileSessionFor`, `activeProfileId` and
 * `currentStores` are the composition root's Profile wiring, and `activity` is a module-level `let`.
 * A copy here would be a second source of truth for "which Profile".
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { megabytes } from '../../shared/clear-data'
import { MAX_ENTRIES as MAX_ACTIVITY_ENTRIES } from '../activity-log'
import type { ActivityStore } from '../activity-store'

/** The slice of the root's `ProfileStores` this family reads. */
interface StoresSlice {
  history: { count(): number }
}

export interface DataCountsIpcDeps {
  /** The session a Profile uses; the root decides which partition that is. */
  profileSessionFor: (profileId: string) => Electron.Session
  /** The active Profile's id, read per call. */
  activeProfileId: () => string
  /** The active Profile's stores, resolved per call. */
  currentStores: () => StoresSlice
  /** The activity store, read per call: null until bootstrap has opened it. */
  activity: () => ActivityStore | null
}

export function registerDataCountsIpc(deps: DataCountsIpcDeps): void {
handleIpc('aster:data:counts', ['shell'], async () => {
  const session = deps.profileSessionFor(deps.activeProfileId())
  const historyStore = deps.currentStores().history
  let cookies = 0
  try {
    cookies = (await session.cookies.get({})).length
  } catch {
    cookies = 0
  }
  let cache = 0
  try {
    cache = megabytes(await session.getCacheSize())
  } catch {
    cache = 0
  }
  return {
    history: historyStore.count(),
    activity: deps.activity()?.list(MAX_ACTIVITY_ENTRIES).length ?? 0,
    cookies,
    cache
  }
})
}
