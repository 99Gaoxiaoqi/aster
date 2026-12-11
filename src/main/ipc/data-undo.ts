/**
 * The data IPC family, part 3 of 3: the undo. `aster:data:undoClear` is the only channel here.
 *
 * The `aster:data:` prefix covers three different questions - a read (`counts`), a write (`clear`), and
 * this undo - and they live in three files for that reason. This one is the restore.
 *
 * The snapshots are not filled here: `clearedDownloads` and `clearedActivity` are kept by the clear
 * paths that own them (`aster:downloads:*` and the activity clear), with a TTL that expires with the
 * toast. This channel only asks one of them to put its rows back, and there are three outcomes:
 *   nothing to restore        false, and the snapshot is left alone (it may expire on its own)
 *   restore returned 0        false, and the snapshot is re-armed: the toast's retry must still work
 *   restored                  true, and the snapshot is dropped (one undo per clear)
 *
 * The page reload is part of the undo, not a courtesy: the surface draws from the store it read at
 * mount, so a restored row would be invisible until the next navigation.
 *
 * Why these five fields come through the door: `downloads` and `activity` are module-level `let`s,
 * the two snapshots are module-level singletons holding the timers, and `reloadInternalPage` is a
 * function of the root's window registry. None of them can be copied without splitting their state.
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { ipcMain } from 'electron'

import type { ActivityEntry } from '../activity-log'
import type { ActivityStore } from '../activity-store'
import type { DownloadRecord, DownloadStore } from '../download-store'
import type { UndoSnapshot } from '../undo-snapshot'

export interface DataUndoIpcDeps {
  /** The download store, read per call: null until bootstrap has created it. */
  downloads: () => DownloadStore | null
  /** The downloads snapshot kept by the downloads clear. */
  clearedDownloads: UndoSnapshot<DownloadRecord>
  /** The activity snapshot kept by the activity clear. */
  clearedActivity: UndoSnapshot<ActivityEntry>
  /** The activity store, read per call for the same reason as `downloads`. */
  activity: () => ActivityStore | null
  /** Reloads an internal page by prefix (`aster://downloads`, `aster://activity`). */
  reloadInternalPage: (prefix: string) => void
}

export function registerDataUndoIpc(deps: DataUndoIpcDeps): void {
ipcMain.handle('aster:data:undoClear', (_event, kind: unknown) => {
  if (kind === 'downloads') {
    if (deps.clearedDownloads.current.length === 0) return false
    const restored = deps.downloads()?.restore(deps.clearedDownloads.current) ?? 0
    if (restored === 0) {
      // The snapshot survives so the toast's retry can work; it still expires with the toast.
      deps.clearedDownloads.rearm()
      return false
    }
    deps.clearedDownloads.drop()
    deps.reloadInternalPage('aster://downloads')
    return true
  }
  if (kind === 'activity') {
    if (deps.clearedActivity.current.length === 0) return false
    const restored = deps.activity()?.restore(deps.clearedActivity.current) ?? 0
    if (restored === 0) {
      deps.clearedActivity.rearm()
      return false
    }
    deps.clearedActivity.drop()
    deps.reloadInternalPage('aster://activity')
    return true
  }
  return false
})
}
