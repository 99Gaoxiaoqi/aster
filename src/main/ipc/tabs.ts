/**
 * The tab IPC family: everything the shell can do to a tab.
 *
 * Owns: `aster:tabs:*`. The prefix covers three different things and this file keeps all three, because
 * the next person will look for them together:
 *   1. the tab's own lifecycle   list, create, activate, close, replay, navigate, back/forward, reload,
 *                                stop, peek, split, take over / hand back, move, pin, close-others
 *   2. the private entry point   `newPrivate` opens a private *window*; no tab is created in the caller
 *   3. sound                     `setMuted`, one line, which used to sit 700 lines from its siblings
 * Three things, one name - that is a naming debt, not a code debt: the channels are named in the IPC
 * contract and in the preload, and renaming them would be a different batch.
 *
 * Does not own: the tab table itself (`browser-manager.ts`, `browser-router.ts`), the window a channel
 * acts on (`browserFor`), the space pins `closeOthers` excludes (`spaces`), or the private window
 * `newPrivate` opens (`openPrivateWindow`). Every handler here is either one forward or that one extra
 * fact; nothing decides what a tab is.
 *
 * The one channel that stays in the root - `aster:tabs:debugTakeOver` - for three reasons, in order:
 *   a. it exists only under `ASTER_TEST_HOOKS=1`; with the variable unset the channel does not exist,
 *      and that absence is the property being protected;
 *   b. `tests/test-hooks.test.ts` locates the registration by counting braces from the guard in
 *      `src/main/index.ts` and requires it to sit inside that block - moving it would mean changing a
 *      test to fit a move, which is the one thing we do not do;
 *   c. it calls the same `takeOverTab` the product calls, so a failure there says something about the
 *      real path. A copy would say nothing. Together with (b) this is the same guard assertion
 *      `aster:extensions:testLoadFolder` gets, and the only reason it is not written again here is
 *      that it already exists and is stricter (it also pins the call).
 *
 * Why three fields come through the door:
 *   browserFor        declared inside `registerIpc()`; importing it would close a cycle through the root
 *   spaces            a module-level `let` holding the space pins `closeOthers` must not close
 *   openPrivateWindow a root function that builds a window; a copy would be a second window factory
 *
 * Registration: called from inside `registerIpc()` after `browserFor` is declared, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'
import { recordCleaned } from '../cleaned-store'

import type { CreateTabOptions } from '../../shared/types'
import type { DropTarget } from '../../shared/tab-drag'
import type { BrowserManager } from '../browser-manager'
import type { SpacesStore } from '../spaces-store'

export interface TabsIpcDeps {
  /** The sending window's manager; every handler starts here and answers its empty value when null. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
  /** The space pins `closeOthers` keeps open, read per call. */
  spaces: () => SpacesStore | null
  /**
   * Opens the private window `aster:tabs:newPrivate` is really about. Typed `void` on purpose: the
   * handler discards the context, and the full shape lives with the window factory.
   */
  openPrivateWindow: () => void
}

export function registerTabsIpc(deps: TabsIpcDeps): void {
handleIpc('aster:tabs:list', ['shell', 'little'], (event) => deps.browserFor(event)?.listTabs() ?? [])
handleIpc('aster:tabs:create', ['shell'], (event, options: CreateTabOptions) => deps.browserFor(event)?.createTab(options))
handleIpc('aster:tabs:activate', ['shell', 'little'], (event, id: number) => deps.browserFor(event)?.activate(id))
handleIpc('aster:tabs:close', ['shell'], (event, id: number) => deps.browserFor(event)?.closeTab(id))
handleIpc('aster:tabs:replay', ['shell'], (event, urls: string[], activeIndex: number) => {
  deps.browserFor(event)?.reopenUserTabs(urls, activeIndex)
  return true
})
handleIpc('aster:tabs:navigate', ['shell'], (event, id: number | undefined, input: string) => deps.browserFor(event)?.navigate(id, input))
handleIpc('aster:tabs:back', ['shell'], (event, id?: number) => deps.browserFor(event)?.goBack(id))
handleIpc('aster:tabs:forward', ['shell'], (event, id?: number) => deps.browserFor(event)?.goForward(id))
handleIpc('aster:tabs:reload', ['shell'], (event, id?: number) => deps.browserFor(event)?.reload(id))
handleIpc('aster:tabs:stop', ['shell'], (event, id?: number) => deps.browserFor(event)?.stop(id))
handleIpc('aster:tabs:peek', ['shell'], (event, id: number) => deps.browserFor(event)?.pages.peekCapture(id) ?? null)
handleIpc('aster:tabs:setSplit', ['shell'], (event, id: number | null) => deps.browserFor(event)?.setSplit(id) ?? null)
handleIpc('aster:tabs:splitId', ['shell'], (event) => deps.browserFor(event)?.splitTabId() ?? null)
handleIpc('aster:tabs:takeOver', ['shell'], (event, id: number) => deps.browserFor(event)?.takeOverTab(id) ?? null)
handleIpc('aster:tabs:handBack', ['shell'], (event, id: number) => deps.browserFor(event)?.handBackTab(id) ?? null)
handleIpc('aster:tabs:move', ['shell'], (event, id: number, target: DropTarget) => deps.browserFor(event)?.moveTab(id, target) ?? false)
handleIpc('aster:tabs:setPinned', ['shell'], (event, id: number, pinned: boolean) => deps.browserFor(event)?.setTabPinned(id, pinned) ?? null)

// Reachable from the tab context menu and from the palette. The snapshot comes back to the renderer so
// `tabs:reopen` can undo it - one undo mechanism, not two.
handleIpc('aster:tabs:closeOthers', ['shell'], (event) => {
  const pinned = deps.spaces()?.state().pins.map((pin) => pin.url) ?? []
  const result = deps.browserFor(event)?.closeOtherTabs(pinned) ?? { closed: 0, restorable: [] }
  recordCleaned(result.restorable)
  return result
})

// Ctrl+Shift+N opens a private *window*. The tab-level private flag still exists for the manager's
// own tests and for a private window's tabs; the action's channel answers null because no tab was
// created in the caller's window.
handleIpc('aster:tabs:newPrivate', ['shell'], () => {
  deps.openPrivateWindow()
  return null
})

handleIpc('aster:tabs:setMuted', ['shell'], (event, id: number, muted: boolean) => deps.browserFor(event)?.setMuted(id, muted) ?? null)
}
