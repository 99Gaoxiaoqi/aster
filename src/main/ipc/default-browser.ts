/**
 * The default-browser IPC family: is this app the default, and let the system ask.
 *
 * Owns: `aster:defaultBrowser:*` - two channels.
 *
 * The reply distinguishes "already the default" from "I opened the page": Windows lets no application
 * make itself the default, so the best an app can do is open Settings at its own page and then read the
 * answer back. Reporting the second as success is how a setting menu becomes a lie - and the old way of
 * reading the answer (`reg query` in a subprocess) blocked the main event loop for about half a second
 * on every settings open, which is why the check goes through Electron instead.
 *
 * Why these two fields come through the door:
 *   app     `isDefaultProtocolClient('https')` and `getName()`
 *   shell   `openExternal` with the documented `ms-settings:defaultapps` scheme
 *
 * Not a dependency: `process.platform`. Both channels answer "unknown" / `opened: false` off Windows
 * rather than pretending, and the platform is a fact about the process, not composition.
 *
 * Registration: called from inside `registerIpc()` where these two handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

export interface DefaultBrowserIpcDeps {
  /** Electron's `app`. */
  app: Pick<Electron.App, 'isDefaultProtocolClient' | 'getName'>
  /** Electron's `shell`, for opening the system's default-apps page. */
  shell: Pick<Electron.Shell, 'openExternal'>
}

export function registerDefaultBrowserIpc(deps: DefaultBrowserIpcDeps): void {
handleIpc('aster:defaultBrowser:status', ['shell'], () => {
  if (process.platform !== 'win32') return { answer: 'unknown' as const, detail: '这个平台还没有实现判定' }
  try {
    // Electron asks the OS directly (measured 0ms on this machine); the old `reg query`
    // subprocess blocked the main event loop for ~0.5s on every settings open.
    return { answer: deps.app.isDefaultProtocolClient('https') ? ('yes' as const) : ('no' as const), detail: '' }
  } catch {
    return { answer: 'unknown' as const, detail: '读不到系统关联' }
  }
})

handleIpc('aster:defaultBrowser:open', ['shell'], () => {
  if (process.platform !== 'win32') return { opened: false }
  // The documented scheme: it opens Settings at this app's default-apps page. It cannot select the
  // app, and pretending otherwise would be the same lie as a fake success above.
  void deps.shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${encodeURIComponent(deps.app.getName())}`)
  return { opened: true }
})
}
