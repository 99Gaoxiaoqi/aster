/**
 * The downloads IPC family: what has been downloaded, and the page that shows it.
 *
 * Owns: `aster:downloads:*` - two channels. The clear/undo pair for this list lives in the `data`
 * family, because that is where clearing things from Settings belongs; this file only reads.
 *
 * Why these two fields come through the door:
 *   downloads   a module-level `let`, null until bootstrap has opened the store
 *   browserFor  the per-window resolver: `open` creates a tab in the window that asked
 *
 * Registration: called from inside `registerIpc()` where these two handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { BrowserManager } from '../browser-manager'
import type { DownloadStore } from '../download-store'

export interface DownloadsIpcDeps {
  /** The download store, read per call. */
  downloads: () => DownloadStore | null
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerDownloadsIpc(deps: DownloadsIpcDeps): void {
handleIpc('aster:downloads:list', ['shell'], () => deps.downloads()?.list() ?? [])

handleIpc('aster:downloads:open', ['shell'], (event) => deps.browserFor(event)?.createTab({ url: 'aster://downloads' }) ?? null)
}
