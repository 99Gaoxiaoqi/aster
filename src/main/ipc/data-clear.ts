/**
 * The data IPC family, part 2 of 3: the write. `aster:data:clear` is the only channel here.
 *
 * The `aster:data:` prefix covers three different questions - a read (`counts`), this write, and an
 * undo (`undoClear`) - and they live in three files for that reason. This one is the write.
 *
 * What "clear" means, per kind, is the whole contract:
 *   history    the Profile's history store
 *   activity   the activity store *and* the runtime that derived from it, in that order
 *   cookies    storage data, not the whole Profile: the Profile also holds the adblock state and the
 *              settings, which nobody asked to lose. The four storages are named rather than implied.
 *   anything else the cache, which is what the checkboxes leave
 *
 * `sanitizeSelection` decides which kinds are real and which were unknown; the answer reports both, so
 * the surface can say "cleared these" and "did not recognise that" instead of silently doing less.
 * It is a leaf import, like `megabytes` in `data-counts.ts`.
 *
 * Why these five fields come through the door: `profileSessionFor`, `activeProfileId` and `storesFor`
 * are the composition root's Profile wiring; `activity` and `activityRuntime` are module-level `let`s.
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { ipcMain } from 'electron'

import { sanitizeSelection } from '../../shared/clear-data'
import type { ActivityRuntime } from '../activity-runtime'
import type { ActivityStore } from '../activity-store'

/** The slice of the root's `ProfileStores` this family writes. */
interface StoresSlice {
  history: { clear(): void }
}

export interface DataClearIpcDeps {
  /** The session a Profile uses; the root decides which partition that is. */
  profileSessionFor: (profileId: string) => Electron.Session
  /** The active Profile's id, read once per call so one clear cannot span two Profiles. */
  activeProfileId: () => string
  /** A Profile's stores by id. */
  storesFor: (profileId: string) => StoresSlice
  /** The activity store, read per call: null until bootstrap has opened it. */
  activity: () => ActivityStore | null
  /** The activity runtime: it holds derived state, so it is cleared with the store. */
  activityRuntime: () => ActivityRuntime | null
}

export function registerDataClearIpc(deps: DataClearIpcDeps): void {
ipcMain.handle('aster:data:clear', async (_event, input: unknown) => {
  const { kinds, unknown } = sanitizeSelection(input)
  const done: string[] = []
  const profileId = deps.activeProfileId()
  const session = deps.profileSessionFor(profileId)
  const historyStore = deps.storesFor(profileId).history

  for (const kind of kinds) {
    if (kind === 'history') {
      historyStore.clear()
      done.push(kind)
      continue
    }
    if (kind === 'activity') {
      deps.activity()?.clear()
      deps.activityRuntime()?.clear()
      done.push(kind)
      continue
    }
    if (kind === 'cookies') {
      // Storage data, not the whole profile: the profile also holds the adblock state and the
      // settings, which nobody asked to lose.'
      await session.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers'] })
      done.push(kind)
      continue
    }
    await session.clearCache()
    done.push(kind)
  }

  return { cleared: done, unknown }
})
}
