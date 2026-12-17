/**
 * The sidebar toolbar's pins: the four channels the toolbar uses to read and reorder what it shows.
 *
 * Owns: `aster:toolbar:*` - list, pin, unpin, reorder. Every handler answers the list that is on disk
 * now, not what the caller asked for: the bar draws the answer, so a rejected id never appears and then
 * disappears on the next read. That is the whole contract of this family, and it is why all four are
 * `toolbarStore?.<write>() ?? []` rather than returning a boolean.
 *
 * Does not own: what a toolbar id means, which ids exist, or where the file lives (`toolbar-store.ts`).
 * The pins are a file of their own, like zoom levels, so a settings write cannot overwrite the layout
 * (and the reverse) - that separation is the store's, not this file's.
 *
 * Why the one field is a getter: `toolbarStore` is a module-level `let` assigned during bootstrap, so a
 * value captured at registration would freeze the null it had then and every read would answer `[]`
 * with no error at all.
 *
 * Registration: called from inside `registerIpc()` where these four handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { ToolbarStore } from '../toolbar-store'

export interface ToolbarIpcDeps {
  /** The pins store, read per call: null until bootstrap has created it. */
  toolbarStore: () => ToolbarStore | null
}

export function registerToolbarIpc(deps: ToolbarIpcDeps): void {
handleIpc('aster:toolbar:list', ['shell'], () => deps.toolbarStore()?.list() ?? [])
handleIpc('aster:toolbar:pin', ['shell'], (_event, id: string) => deps.toolbarStore()?.pin(id) ?? [])
handleIpc('aster:toolbar:unpin', ['shell'], (_event, id: string) => deps.toolbarStore()?.unpin(id) ?? [])
handleIpc('aster:toolbar:reorder', ['shell'], (_event, ids: string[]) => deps.toolbarStore()?.reorder(ids) ?? [])
}
