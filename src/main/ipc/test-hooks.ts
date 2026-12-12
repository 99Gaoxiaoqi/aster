/**
 * The test-hook IPC family: channels that exist only under `ASTER_TEST_HOOKS=1`.
 *
 * Owns: `aster:tabs:debugTakeOver` today. The condition is inside `register*`, not at the call site:
 * with the variable unset the channel does not exist and `invoke` rejects, which is what makes the
 * hook provably absent - and putting the `if` here keeps that property true no matter who calls this
 * function, instead of leaving it to the caller to remember.
 *
 * The throw path is the same one `takeOver` uses, so a failure here fails the way the UI already
 * renders (`null` when the tab is not there).
 *
 * Why this field comes through the door: `browserFor` is the per-window resolver defined inside
 * `registerIpc()`.
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { ipcMain } from 'electron'

import type { BrowserManager } from '../browser-manager'

export interface TestHooksIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerTestHooksIpc(deps: TestHooksIpcDeps): void {
// Same call as takeOver, so a failure here fails through the same throw path the UI already
// renders. Registered only under ASTER_TEST_HOOKS=1: with the variable unset the channel
// does not exist and invoke rejects, which is what makes the hook provably absent.
if (process.env.ASTER_TEST_HOOKS === '1') {
  ipcMain.handle('aster:tabs:debugTakeOver', (event, id: number) => deps.browserFor(event)?.takeOverTab(id) ?? null)
}
}
