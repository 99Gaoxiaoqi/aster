/**
 * The window-lifecycle IPC family: what this window is, how it closes, and how another one opens.
 *
 * Owns: `aster:window:*` (seven channels), `aster:little:moveToAster`, and the app's own two -
 * `aster:app:quit` and `aster:app:version`. That is one question, not two prefixes: the page can ask
 * which kind of window it is in, change that window's state, open a regular one, and (from a Little
 * window) move its tab into a regular window; the app channels are the ones that end the process and
 * name its version, which is what the surface shows beside that window.
 *
 * Why these five fields come through the door:
 *   windowFor              the per-window resolver defined inside `registerIpc()` (context first, then
 *                          the main window), so a channel answered for the window that asked
 *   contextOfEvent         the full context, needed for `kind` and by the Little move
 *   openNewRegularWindow   lives in the composition root: it builds a context, opens the initial page
 *                          and shows the window - lifecycle, not a handler
 *   moveLittleToRegular    the same reason: it creates and closes windows
 *   app                    Electron's `app`, for `quit()` and `getVersion()`
 *
 * `WindowSlice` is the part of the window factory's `WindowContext` read here, written locally for the
 * same reason as in `page.ts` and `find.ts`: these handlers need the slice, not the whole shape.
 *
 * Registration: called from inside `registerIpc()` where these handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { ipcMain } from 'electron'

import type { WindowKind } from '../../shared/window-model'

/** The slice of the root's `WindowContext` read here. */
interface WindowSlice {
  readonly kind: WindowKind
  readonly win: Electron.BrowserWindow
}

export interface WindowIpcDeps {
  /** The sending window, or the main window when the event has none. */
  windowFor: (event: Electron.IpcMainInvokeEvent) => Electron.BrowserWindow | null
  /** The sending window's context. */
  contextOfEvent: (event: Electron.IpcMainInvokeEvent) => WindowSlice | null
  /** Opens a regular window and shows it. */
  openNewRegularWindow: () => void
  /** Moves a Little window's active tab into a regular window, then closes the Little one. */
  moveLittleToRegular: (context: WindowSlice) => boolean
  /** Electron's `app`. */
  app: Pick<Electron.App, 'quit' | 'getVersion'>
}

export function registerWindowIpc(deps: WindowIpcDeps): void {
ipcMain.handle('aster:window:minimize', (event) => deps.windowFor(event)?.minimize())

ipcMain.handle('aster:window:maximize', (event) => {
  const win = deps.windowFor(event)
  if (win?.isMaximized()) win.unmaximize()
  else win?.maximize()
  return win?.isMaximized() ?? false
})

ipcMain.handle('aster:window:close', (event) => deps.windowFor(event)?.close())

ipcMain.handle('aster:window:fullscreen', (event) => {
  const win = deps.windowFor(event)
  if (win === null) return false
  const next = !win.isFullScreen()
  win.setFullScreen(next)
  return next
})

ipcMain.handle('aster:window:new', () => {
  deps.openNewRegularWindow()
  return true
})

// What kind of window asked. The renderer hides the agent surface in a private window; nothing in
// the page can change this answer.
ipcMain.handle('aster:window:kind', (event) => deps.contextOfEvent(event)?.kind ?? 'regular')

ipcMain.handle('aster:little:moveToAster', (event) => {
  const context = deps.contextOfEvent(event)
  return context === null ? false : deps.moveLittleToRegular(context)
})

ipcMain.handle('aster:app:quit', () => deps.app.quit())

ipcMain.handle('aster:window:isMaximized', (event) => deps.windowFor(event)?.isMaximized() ?? false)

ipcMain.handle('aster:app:version', () => deps.app.getVersion())
}
