/**
 * The find-in-page IPC family: start a search, and stop it.
 *
 * Owns: `aster:find:*` - two channels and one promise that is not obvious from the names:
 *
 *   The count is not this app's arithmetic. `findInPage` returns a request id and reports the match
 *   through a `found-in-page` event, per webContents. So the listener is attached to the page that is
 *   showing right now, and the answer is forwarded to the window as `aster:find:result`.
 *
 *   The listener is removed before the next search, because one left attached to a page that has since
 *   navigated reports matches for a page nobody is looking at.
 *
 * Does not own: Chromium's finder, the page, or the window the result is forwarded to. `start` reads
 * two optional fields off an unknown object (`forward`, `findNext`) because the renderer is not bound
 * by these types; neither field is trusted beyond `=== false` / `=== true`.
 *
 * Why these two fields come through the door:
 *   browserFor      the per-window resolver defined inside `registerIpc()`
 *   contextOfEvent  the window context the result is sent to (its `win`), the same level up
 *
 * The `WindowSlice` below is the part of the window factory's `WindowContext` read here, written
 * locally for the same reason as in `page.ts`: this handler needs the slice, not the whole shape.
 *
 * Registration: called from inside `registerIpc()` where these two handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { BrowserManager } from '../browser-manager'

/** The slice of the root's `WindowContext` read here. */
interface WindowSlice {
  win: Electron.BrowserWindow
}

export interface FindIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
  /** The sending window's context, for forwarding `found-in-page`. */
  contextOfEvent: (event: Electron.IpcMainInvokeEvent) => WindowSlice | null
}

export function registerFindIpc(deps: FindIpcDeps): void {
handleIpc('aster:find:start', ['shell'], (event, text: unknown, options: unknown) => {
  const manager = deps.browserFor(event)
  const query = typeof text === 'string' ? text : ''
  const wc = manager?.pages.activeWebContents() ?? null
  if (wc === null) return { started: false, reason: '没有在显示的页面' }
  if (query === '') {
    wc.stopFindInPage('clearSelection')
    return { started: false, reason: '' }
  }
  const forward = (options as { forward?: boolean } | null)?.forward !== false
  const findNext = (options as { findNext?: boolean } | null)?.findNext === true
  const context = deps.contextOfEvent(event)

  const listener = (_eventInner: Electron.Event, result: Electron.FoundInPageResult): void => {
    if (context === null || context.win.isDestroyed()) return
    context.win.webContents.send('aster:find:result', {
      current: result.activeMatchOrdinal,
      total: result.matches
    })
  }
  wc.removeAllListeners('found-in-page')
  wc.on('found-in-page', listener)
  // `findNext` with a text means "continue this search", which is what Enter does; without it the
  // search starts over, which is what typing another character means.
  wc.findInPage(query, { forward, findNext })
  return { started: true, reason: '' }
})

handleIpc('aster:find:stop', ['shell'], (event) => {
  const manager = deps.browserFor(event)
  const wc = manager?.pages.activeWebContents() ?? null
  if (wc === null) return false
  wc.removeAllListeners('found-in-page')
  // keepSelection: closing the bar leaves the found text selected, the way every browser does.
  manager?.pages.stopFindInPage('keepSelection')
  return true
})
}
