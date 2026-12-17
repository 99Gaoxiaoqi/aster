/**
 * The scheduled-task IPC family: the four channels the scheduler page uses to read and edit the list.
 *
 * Owns: `aster:scheduled:*` - list, add, remove, set (enable / disable). The answers are the store's:
 * `list` is the rows, `add` is the row that was created or `null` when the spec was refused, and the
 * two edits are booleans. Nothing here decides what a valid schedule is.
 *
 * Does not own: the spec's shape or its validation (`scheduled-store.ts`), when a task actually fires
 * (`scheduler.ts`), or who runs it (`skill-schedule-runner.ts`). Both writes take the request object
 * and forward one field (`request?.spec`, `request?.id` + `request?.enabled`) rather than trusting the
 * caller to have sent a whole object - a renderer that sends nothing must not throw inside main.
 *
 * Why the one field is a getter: `scheduled` is a module-level `let` assigned during bootstrap, after
 * `registerIpc()` has run, so a value captured at registration would freeze its null and every answer
 * would be the empty one with no error.
 *
 * Registration: called from inside `registerIpc()` where these four handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { ScheduledStore } from '../scheduled-store'

export interface ScheduledIpcDeps {
  /** The scheduled-task store, read per call: null until bootstrap has created it. */
  scheduled: () => ScheduledStore | null
}

export function registerScheduledIpc(deps: ScheduledIpcDeps): void {
handleIpc('aster:scheduled:list', ['shell'], () => deps.scheduled()?.list() ?? [])
handleIpc('aster:scheduled:add', ['shell'], (_event, request: { spec: unknown }) =>
  deps.scheduled()?.add(request?.spec) ?? null
)
handleIpc('aster:scheduled:remove', ['shell'], (_event, id: string) => deps.scheduled()?.remove(id) ?? false)
handleIpc('aster:scheduled:set', ['shell'], (_event, request: { id: string; enabled: boolean }) =>
  deps.scheduled()?.setEnabled(request?.id, request?.enabled) ?? false
)
}
