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

import { handleIpc } from '../ipc-handle'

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
handleIpc('aster:window:minimize', ['shell'], (event) => deps.windowFor(event)?.minimize())

handleIpc('aster:window:maximize', ['shell'], (event) => {
  const win = deps.windowFor(event)
  if (win?.isMaximized()) win.unmaximize()
  else win?.maximize()
  return win?.isMaximized() ?? false
})

handleIpc('aster:window:close', ['shell', 'little'], (event) => deps.windowFor(event)?.close())

handleIpc('aster:window:fullscreen', ['shell'], (event) => {
  const win = deps.windowFor(event)
  if (win === null) return false
  const next = !win.isFullScreen()
  win.setFullScreen(next)
  return next
})

handleIpc('aster:window:new', ['shell'], () => {
  deps.openNewRegularWindow()
  return true
})

// What kind of window asked. The renderer hides the agent surface in a private window; nothing in
// the page can change this answer.
handleIpc('aster:window:kind', ['shell'], (event) => deps.contextOfEvent(event)?.kind ?? 'regular')

handleIpc('aster:little:moveToAster', ['little'], (event) => {
  const context = deps.contextOfEvent(event)
  return context === null ? false : deps.moveLittleToRegular(context)
})

handleIpc('aster:app:quit', ['shell'], () => deps.app.quit())

handleIpc('aster:window:isMaximized', ['shell'], (event) => deps.windowFor(event)?.isMaximized() ?? false)

handleIpc('aster:app:version', ['shell'], () => deps.app.getVersion())
}
