/**
 * The activity IPC family: the feed's three reads and the channel that opens its page.
 *
 * Owns: `aster:activity:*`. Two shapes sit under one prefix and both belong here:
 *   1. the feed      health, list, clear - straight forwards to `ActivityStore`
 *   2. its page      `open` creates an `aster://activity` tab in the sending window's manager
 * `open` is not a feed read at all; it is here because it is the only door the feed's page needs, and
 * a separate file for one line would hide it. `aster:downloads:open` right below has the same shape.
 *
 * Does not own: what an activity row is, how it is stored or filtered (`activity-store.ts`,
 * `activity-filter.ts`), the page itself (`aster://activity`), or which window a tab opens in
 * (`browserFor`). `list`'s default of 200 is the one decision in this file, and it is a page size, not
 * a retention rule - retention belongs to the store.
 *
 * Why these two fields come through the door:
 *   activity    a module-level `let`, null until bootstrap has opened the database
 *   browserFor  the per-window resolver defined inside `registerIpc()`; importing it would mean
 *               importing the composition root - a cycle the gates reject
 *
 * Registration: called from inside `registerIpc()` where these four handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { ActivityStore } from '../activity-store'
import type { BrowserManager } from '../browser-manager'

export interface ActivityIpcDeps {
  /** The activity store, read per call: null until bootstrap has opened it. */
  activity: () => ActivityStore | null
  /** The sending window's manager, for the tab `open` creates. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerActivityIpc(deps: ActivityIpcDeps): void {
handleIpc('aster:activity:health', ['shell'], () => deps.activity()?.health() ?? null)
handleIpc('aster:activity:list', ['shell'], (_event, limit?: number) => deps.activity()?.list(limit ?? 200) ?? [])
handleIpc('aster:activity:clear', ['shell'], () => {
  deps.activity()?.clear()
  return []
})
handleIpc('aster:activity:open', ['shell'], (event) => deps.browserFor(event)?.createTab({ url: 'aster://activity' }) ?? null)
}
