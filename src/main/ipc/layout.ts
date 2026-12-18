/**
 * The page-layout IPC family: where the page sits inside the window, and whether it is drawn.
 *
 * Owns: `aster:layout:*` - two channels, both one call into the sending window's manager.
 *
 * Why this field comes through the door: `browserFor` is the per-window resolver defined inside
 * `registerIpc()`, and both channels are answered by the manager of the window that asked.
 *
 * Registration: called from inside `registerIpc()` where these two handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { BrowserManager } from '../browser-manager'

export interface LayoutIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerLayoutIpc(deps: LayoutIpcDeps): void {
handleIpc('aster:layout:setContentBounds', ['shell', 'little'], (event, bounds) => deps.browserFor(event)?.setContentBounds(bounds))
handleIpc('aster:layout:setPageHidden', ['shell', 'little'], (event, hidden: boolean) => deps.browserFor(event)?.setPageHidden(hidden))
}
