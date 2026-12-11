/**
 * The page IPC family: what the shell can ask of the page a window is showing.
 *
 * Owns: `aster:page:*` - hang (wait / stop), command (print, view-source, devtools, zoom and the rest
 * of Chromium's own commands), the three translation switches, and reader.
 *
 * Does not own: what a command does (`page-commands-ipc.ts` builds the listener, and the five methods
 * it uses are named in `CommandableContents`), what translation does (`browser-manager.ts`), or which
 * window an event came from (`browserFor` / `contextOfEvent`). `page:command` is the only one that is
 * not a one-liner: it hands the command listener a way to reach the active page of the *sending*
 * window, and that callback is the whole of the wiring.
 *
 * Why these fields come through the door:
 *   browserFor      the per-window resolver defined inside `registerIpc()`
 *   contextOfEvent  the same resolver one level up: the window context, which owns `browser`
 *   both would mean importing the composition root, a cycle the gates reject
 * `createPageCommandListener` is imported directly: it is a leaf module with no route back to the root.
 *
 * The `WindowSlice` below is the part of the root's `WindowContext` these handlers read. It is written
 * here rather than imported because `WindowContext` is local to `src/main/index.ts`; a structural slice
 * keeps that fact visible instead of moving the type out as a side effect of a move.
 *
 * Registration: called from inside `registerIpc()` where these handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { ipcMain } from 'electron'

import type { BrowserManager } from '../browser-manager'
import { createPageCommandListener } from '../page-commands-ipc'

/** The slice of the root's `WindowContext` read here. */
interface WindowSlice {
  browser: { activePageContents(): unknown }
}

export interface PageIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
  /** The sending window's context, for `page:command`. */
  contextOfEvent: (event: Electron.IpcMainInvokeEvent) => WindowSlice | null
}

export function registerPageIpc(deps: PageIpcDeps): void {
ipcMain.handle('aster:page:hang', (event, op: 'wait' | 'stop') =>
  deps.browserFor(event)?.hangAction(op === 'stop' ? 'stop' : 'wait') ?? { stopped: false, reason: 'not-hanging' }
)
ipcMain.handle(
  'aster:page:command',
  // WebContents satisfies CommandableContents structurally; the interface names only the five
  // methods the commands use, so the cast is the type system asking to be told what it already is.
  createPageCommandListener((event) => {
    const context = deps.contextOfEvent(event as Electron.IpcMainInvokeEvent)
    return (context?.browser.activePageContents() ?? null) as never
  })
)
ipcMain.handle('aster:page:translatePage', (event, id?: number) => deps.browserFor(event)?.translatePage(id) ?? false)
ipcMain.handle('aster:page:translateOriginal', (event, id?: number) => deps.browserFor(event)?.showOriginal(id) ?? false)
ipcMain.handle('aster:page:translateSite', (event, id?: number) => deps.browserFor(event)?.toggleSiteTranslation(id) ?? false)

ipcMain.handle('aster:page:reader', (event, id?: number) => deps.browserFor(event)?.openReader(id) ?? false)
}
