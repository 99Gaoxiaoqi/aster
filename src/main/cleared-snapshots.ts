/**
 * The one undo slot each list has after a clear.
 *
 * They live here rather than in the composition root because two different surfaces have to agree about
 * them: the clear runs inside the `aster://` page (a GET that writes), and the undo runs in the toast's IPC
 * handler. While the snapshots were module-level `let`s of `index.ts`, the page could only reach them by
 * being a nested function of bootstrap - which is exactly the shape #110 removes.
 *
 * One slot per list, not a general history: the undo lives next to the message for five seconds, so the
 * only snapshot that can still be used is the most recent one. Keeping more would be a second history
 * nobody asked for - and the timer below is what stops even this one outliving its toast.
 */
import type { ActivityEntry } from './activity-log'
import type { DownloadRecord } from './download-store'
import { UndoSnapshot } from './undo-snapshot'

const CLEAR_UNDO_MS = 5_000
const undoTimers = {
  set: (callback: () => void, ms: number): unknown => setTimeout(callback, ms),
  clear: (handle: unknown): void => clearTimeout(handle as NodeJS.Timeout)
}

export const clearedDownloads = new UndoSnapshot<DownloadRecord>(CLEAR_UNDO_MS, undoTimers)
export const clearedActivity = new UndoSnapshot<ActivityEntry>(CLEAR_UNDO_MS, undoTimers)
