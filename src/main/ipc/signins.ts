/**
 * The sign-ins IPC family: the six channels the settings list and one row's actions need.
 *
 * Owns: `aster:signins:*` - list, remove, check, renew, keepAlive, open. Every handler is a forward
 * to `SignIns` plus the empty answer for "it is not up yet": `[]` for the five list-shaped ones and
 * `true` for open, which only reports that the click was accepted (it opens a row's site, it does
 * not promise the page loaded).
 *
 * The answer carries the evidence, not just a badge: the only way a person can tell a wrong verdict
 * from a right one is to see what it was decided on.
 *
 * Does not own: what a sign-in is, which cookies count as auth, when a site is rescanned, or what
 * opening a row does - `sign-ins.ts` decides all of that. It does not even decide whether `check`
 * scans everything or one site: the argument is forwarded and `SignIns` picks, so the two paths stay
 * one channel and one behaviour.
 *
 * Why the one field is the getter `() => SignIns | null` and not the instance: the module-level
 * `signIns` is declared null and only assigned once startup has built the store, the session and the
 * notifier - which happens after `registerIpc()` runs. Passing the value would pin that null for the
 * life of the app and every channel would answer its empty value with no error at all. That silent
 * shape is the failure this batch is meant to remove, not one it should add.
 *
 * Registration: called from inside `registerIpc()` where the six handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { ipcMain } from 'electron'

import type { SignIns } from '../sign-ins'

export interface SignInsIpcDeps {
  /** The tracked sign-ins, read per call: null until startup has built it. */
  signIns: () => SignIns | null
}

export function registerSignInsIpc(deps: SignInsIpcDeps): void {
ipcMain.handle('aster:signins:list', () => deps.signIns()?.rows() ?? [])
ipcMain.handle('aster:signins:remove', (_event, site: string) => deps.signIns()?.remove(site) ?? [])
ipcMain.handle('aster:signins:check', async (_event, site?: string) => {
  const tracker = deps.signIns()
  if (tracker === null) return []
  if (typeof site === 'string' && site !== '') await tracker.checkSite(site)
  else await tracker.scan()
  return tracker.rows()
})
ipcMain.handle('aster:signins:renew', (_event, site: string) => deps.signIns()?.renewNow(site) ?? [])
ipcMain.handle('aster:signins:keepAlive', (_event, site: string, keepAlive: boolean) =>
  deps.signIns()?.setKeepAlive(site, keepAlive === true) ?? []
)
ipcMain.handle('aster:signins:open', (_event, site: string) => {
  deps.signIns()?.open(site)
  return true
})
}
