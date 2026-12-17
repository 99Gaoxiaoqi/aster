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
 * The `WindowSlice` below is the part of the window factory's `WindowContext` these handlers read. It
 * is written here because a structural slice keeps this file's needs visible instead of importing the
 * whole window shape as a side effect of a move.
 *
 * Registration: called from inside `registerIpc()` where these handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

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
handleIpc('aster:page:hang', ['shell'], (event, op: 'wait' | 'stop') =>
  deps.browserFor(event)?.hangAction(op === 'stop' ? 'stop' : 'wait') ?? { stopped: false, reason: 'not-hanging' }
)
handleIpc(
  'aster:page:command',
  ['shell'],
  // WebContents satisfies CommandableContents structurally; the interface names only the five
  // methods the commands use, so the cast is the type system asking to be told what it already is.
  createPageCommandListener((event) => {
    const context = deps.contextOfEvent(event as Electron.IpcMainInvokeEvent)
    return (context?.browser.activePageContents() ?? null) as never
  })
)
handleIpc('aster:page:translatePage', ['shell'], (event, id?: number) => deps.browserFor(event)?.pages.translatePage(id) ?? false)
handleIpc('aster:page:translateOriginal', ['shell'], (event, id?: number) => deps.browserFor(event)?.pages.showOriginal(id) ?? false)
handleIpc('aster:page:translateSite', ['shell'], (event, id?: number) => deps.browserFor(event)?.pages.toggleSiteTranslation(id) ?? false)

handleIpc('aster:page:reader', ['shell'], (event, id?: number) => deps.browserFor(event)?.pages.openReader(id) ?? false)
}
