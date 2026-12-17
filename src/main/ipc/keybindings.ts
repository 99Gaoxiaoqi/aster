/**
 * The keybindings IPC family: the table the settings page draws, and saving a new set of overrides.
 *
 * Owns: `aster:keybindings:*` - two channels, one read and one write. `get` builds the table from the
 * action table (`ACTIONS`) and the current overrides; `save` validates, stores, then re-registers the
 * shortcuts on every live window so the new key works now rather than after a restart.
 *
 * Why these four fields come through the door - this is the "one `let`, two doors" case:
 *   keyOverrides / setKeyOverrides
 *       `keyOverrides` stays a module-level `let` in the composition root because two other places own
 *       it: the persisted file is loaded into it at startup, and every new window's shortcut binder is
 *       created with it. Handing the family the variable itself would give the process a second owner;
 *       handing it a getter and a setter keeps the root the only owner and makes the write explicit.
 *   windows
 *       `save` re-registers on every live window; that registry belongs to the root.
 *   app
 *       `getPath('userData')`, where `keybindings.json` lives.
 *
 * Why `ACTIONS`, `registerShortcuts`, `collisions`, `sanitizeOverrides` and `overrideProblem` are
 * imports rather than fields: they are leaves (the action table and pure helpers), the same shape as
 * `megabytes` in `data-counts.ts`. Nothing in them belongs to the root's state.
 *
 * Registration: called from inside `registerIpc()` where these two handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ACTIONS } from '../../shared/actions'
import type { WindowKind } from '../../shared/window-model'
import { collisions, overrideProblem, sanitizeOverrides, type KeyOverrides } from '../keybindings'
import { registerShortcuts, type ShortcutBinding } from '../shortcuts'

/** The slice of the root's `WindowContext` the save path touches. */
interface WindowSlice {
  readonly kind: WindowKind
  readonly win: Electron.BrowserWindow
  shortcuts: ShortcutBinding | null
  browser: { setShortcutBinder(binding: ShortcutBinding): void }
}

export interface KeybindingsIpcDeps {
  /** The overrides currently in force. */
  keyOverrides: () => KeyOverrides
  /** The one write door: the root stays the owner of the variable. */
  setKeyOverrides: (next: KeyOverrides) => void
  /** Every live window, so the new keys apply without a restart. */
  windows: { all(): Array<{ value: WindowSlice }> }
  /** Electron's `app`, for `getPath('userData')`. */
  app: Pick<Electron.App, 'getPath'>
}

export function registerKeybindingsIpc(deps: KeybindingsIpcDeps): void {
handleIpc('aster:keybindings:get', ['shell'], () => {
  const table = ACTIONS.filter((action) => action.accelerator !== null).map((action) => ({
    id: action.id,
    label: action.label,
    accelerator: action.accelerator,
    override: deps.keyOverrides()[action.id] === undefined ? null : deps.keyOverrides()[action.id]
  }))
  return { table, collisions: collisions(deps.keyOverrides()) }
})

handleIpc('aster:keybindings:save', ['shell'], (_event, raw: unknown) => {
  const { overrides, problems } = sanitizeOverrides(raw)
  const problem = overrideProblem(overrides)
  if (problem !== null) return { saved: false, reason: problem, problems }
  deps.setKeyOverrides(overrides)
  writeFileSync(join(deps.app.getPath('userData'), 'keybindings.json'), JSON.stringify(overrides, null, 2), 'utf8')
  // Re-register on every live window: the new key works now, not after a restart. A window's page
  // views must be handed the new binder, or a page that was clicked keeps the old table.
  for (const entry of deps.windows.all()) {
    const context = entry.value
    if (context.kind === 'little') continue
    context.shortcuts?.dispose()
    context.shortcuts = registerShortcuts(context.win, ACTIONS, deps.keyOverrides())
    context.browser.setShortcutBinder(context.shortcuts)
  }
  return { saved: true, problems }
})
}
