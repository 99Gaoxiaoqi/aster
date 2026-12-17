/**
 * The tab-groups IPC family: the six channels the strip uses to create, rename, recolour, collapse and
 * delete a group.
 *
 * Owns: `aster:groups:*` and nothing else. Every handler is one line - ask the sending window's manager
 * for the answer, and answer with the empty value when there is no manager yet. The defaults are the
 * contract: the list channels answer `[]` and the item channels answer `null`, so a renderer that reads
 * `groups.length` never has to special-case "the window is not up".
 *
 * Does not own: what a group *is*, or which window a tab belongs to (`browser-manager.ts` /
 * `browser-router.ts`). The group's storage, ordering and collapse rules all live in the manager; this
 * file only asks it. It also does not decide which manager serves an event - that is `browserFor`, and
 * it is the whole dependency.
 *
 * Why the one field comes through the door: `browserFor` is defined inside `registerIpc()` (it is the
 * single "which manager owns this event" resolver), so importing it here would mean importing the
 * composition root - a cycle the gates would reject.
 *
 * Registration: called from inside `registerIpc()` after `browserFor` is declared, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { BrowserManager } from '../browser-manager'

export interface GroupsIpcDeps {
  /** The sending window's manager, or null when the event has no window (a closed one still in flight). */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerGroupsIpc(deps: GroupsIpcDeps): void {
handleIpc('aster:groups:list', ['shell'], (event) => deps.browserFor(event)?.listGroups() ?? [])
handleIpc('aster:groups:create', ['shell'], (event, name: string, color: string) => deps.browserFor(event)?.createGroup(name, color) ?? null)
handleIpc('aster:groups:setName', ['shell'], (event, id: string, name: string) => deps.browserFor(event)?.renameGroup(id, name) ?? [])
handleIpc('aster:groups:setColor', ['shell'], (event, id: string, color: string) => deps.browserFor(event)?.setGroupColor(id, color) ?? [])
handleIpc('aster:groups:setCollapsed', ['shell'], (event, id: string, collapsed: boolean) =>
  deps.browserFor(event)?.setGroupCollapsed(id, collapsed) ?? []
)
handleIpc('aster:groups:remove', ['shell'], (event, id: string) => deps.browserFor(event)?.removeGroup(id) ?? [])
}
