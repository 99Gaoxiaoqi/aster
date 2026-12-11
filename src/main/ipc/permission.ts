/**
 * The site-permission IPC family: answer a permission card, list what is remembered, forget one.
 *
 * Owns: `aster:permission:*` - three channels, all answered by the sending window's manager.
 *
 * Does not own: the decision itself (`ConfirmAction` and the store live under `site-permissions/`) or
 * the card the renderer is showing.
 *
 * Why this field comes through the door: `browserFor` is the per-window resolver defined inside
 * `registerIpc()`. A permission is remembered per origin in that window's session, so answering from
 * a process-wide lookup would remember it in the wrong profile.
 *
 * Registration: called from inside `registerIpc()` where these three handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { ipcMain } from 'electron'

import type { ConfirmAction } from '../../shared/types'
import type { BrowserManager } from '../browser-manager'

export interface PermissionIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerPermissionIpc(deps: PermissionIpcDeps): void {
ipcMain.handle('aster:permission:respond', (event, id: string, allowed: boolean, remember: boolean) =>
  deps.browserFor(event)?.respondPermission(id, allowed, remember) ?? false
)
ipcMain.handle('aster:permission:list', (event) => deps.browserFor(event)?.listPermissions() ?? [])
ipcMain.handle('aster:permission:forget', (event, origin: string, action: ConfirmAction) =>
  deps.browserFor(event)?.forgetPermission(origin, action)
)
}
