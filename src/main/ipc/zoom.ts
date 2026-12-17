/**
 * The page-zoom IPC family: step the zoom one notch, and reset it.
 *
 * Owns: `aster:zoom:*` - two channels. Both hand the window's manager the shared zoom store before
 * acting, because the store is where a page's level is remembered across navigation.
 *
 * Why these two fields come through the door:
 *   browserFor  the per-window resolver defined inside `registerIpc()`
 *   zoomStore   a module-level `let`, null until bootstrap has created it; a copy here would be a
 *               second answer to "which zoom store is current"
 *
 * Registration: called from inside `registerIpc()` where these two handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { BrowserManager } from '../browser-manager'
import type { ZoomStore } from '../zoom-store'

export interface ZoomIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
  /** The shared zoom store, read per call. */
  zoomStore: () => ZoomStore | null
}

export function registerZoomIpc(deps: ZoomIpcDeps): void {
handleIpc('aster:zoom:step', ['shell'], (event, direction: 1 | -1) => {
  const store = deps.zoomStore()
  const manager = deps.browserFor(event)
  if (store === null || manager === null) return 1
  manager.setZoomStore(store)
  return manager.stepZoom(direction)
})

handleIpc('aster:zoom:reset', ['shell'], (event) => {
  const store = deps.zoomStore()
  const manager = deps.browserFor(event)
  if (store === null || manager === null) return 1
  manager.setZoomStore(store)
  return manager.resetZoom()
})
}
