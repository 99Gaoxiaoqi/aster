/**
 * The sign-in-state IPC family: whether a tab is signed in, answered with the evidence it was decided on.
 *
 * Owns: `aster:login:state`. The cookies are read from the session that tab actually uses, redacted
 * before anything else in this process touches them, and turned into a verdict by `login-state.ts`.
 *
 * Why these three fields come through the door:
 *   browser       the fallback for "no tab id": the window's active tab - a module-level `let`
 *   managerOfTab  the lookup by tab id, for a tab in any window
 *   webSession    a module-level `let` that the split-layout switch replaces; a captured value would
 *                 be the session of the layout that was in force at startup
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { session as electronSession } from 'electron'
import { handleIpc } from '../ipc-handle'

import { inferLoginState, redactCookies } from '../login-state'
import type { BrowserManager } from '../browser-manager'

export interface LoginIpcDeps {
  /** The current manager, for the no-tab-id case. */
  browser: () => BrowserManager | null
  /** The manager that owns a tab id, or null. */
  managerOfTab: (tabId: number) => BrowserManager | null
  /** The page session the split layout uses, read per call. */
  webSession: () => Electron.Session | null
}

export function registerLoginIpc(deps: LoginIpcDeps): void {
handleIpc('aster:login:state', ['shell'], async (_event, tabId?: number) => {
  const record = tabId === undefined ? deps.browser()?.activeTab() ?? null : deps.managerOfTab(tabId)?.getTab(tabId) ?? null
  if (record === null) return null
  const url = record.url
  const target = url === '' ? electronSession.defaultSession : deps.webSession() ?? electronSession.defaultSession
  const raw = await target.cookies.get({ url }).catch(() => [])
  // Redacted before anything else touches them: after this line the values do not exist in this process.
  const meta = redactCookies(raw)
  // Seconds, not milliseconds - Electron reports expiry that way, and mixing them makes every cookie look
  // like it expires in fifty thousand years.
  return inferLoginState(meta, Math.floor(Date.now() / 1000))
})
}
