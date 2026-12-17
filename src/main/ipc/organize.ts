/**
 * The tab-organise IPC family: propose a grouping, apply it, undo it.
 *
 * Owns: `aster:organize:*` - three channels, the per-window `ports` map, and the module-level
 * `organizeSessions` that keeps each window's proposal and its undo.
 *
 * Why three channels instead of one with a mode flag: carried over with the code, unchanged - one entry
 * point that can both read and write is one where "just show me" and "do it" look the same from outside.
 *
 * Why these two fields come through the door:
 *   browserFor  the per-window resolver defined inside `registerIpc()`
 *   agent       a module-level `let` that bootstrap sets later; a captured value would be the null of
 *               the moment this ran
 *
 * What did not come through the door: `ports` and `organizeSessions` were private to the root's file
 * scope, so they move here rather than widening it.
 *
 * Registration: called from inside `registerIpc()` where these three handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { OrganizeSessions, type OrganizePort } from '../tab-organizer'
import type { AgentHost } from '../agent-host'
import type { BrowserManager } from '../browser-manager'

export interface OrganizeIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
  /** The running agent, read per call. */
  agent: () => AgentHost | null
}

/** Proposals and their undo, per window. See `OrganizeSessions`. */
const organizeSessions = new OrganizeSessions()

export function registerOrganizeIpc(deps: OrganizeIpcDeps): void {
// Organising tabs: "suggest" reads and returns, "apply" writes, "undo" puts back. Three handlers rather
// than one with a mode flag, because a single entry point that can both read and write is one where
// "just show me" and "do it" look the same from the outside.
/**
 * The organise port: a proposal speaks **tab ids**, `assignGroup` speaks **webContents ids**.
 *
 * Found in a window: the first apply moved three of six tabs, because tab ids and webContents ids
 * happen to run 1,2,3 for a while and then diverge - so the first few matched and the rest were
 * silently skipped. A silent skip is the worst shape here: the group exists, the sidebar draws it,
 * and half the tabs that should be in it are not.
 */
const ports = new WeakMap<BrowserManager, OrganizePort>()
const organizePortOnce = (manager: BrowserManager): OrganizePort => {
  const existing = ports.get(manager)
  if (existing !== undefined) return existing
  const made: OrganizePort = {
    listTabs: () => manager.listTabs(),
    listGroups: () => manager.listGroups(),
    createGroup: (name, color) => manager.createGroup(name, color),
    assignGroup: (tabIds, groupId) =>
      manager.assignGroup(
        tabIds
          .map((id) => manager.webContentsOf(id)?.id)
          .filter((id): id is number => id !== undefined),
        groupId
      ),
    removeGroup: (id) => manager.removeGroup(id)
  }
  ports.set(manager, made)
  return made
}

handleIpc('aster:organize:suggest', ['shell'], async (event) => {
  const target = deps.browserFor(event)
  if (target === null) return { ok: false, reason: 'no-tabs' }
  return organizeSessions.suggest(organizePortOnce(target), async (request) => {
    // One read into a local: the null check and the call must see the same host.
    const agent = deps.agent()
    if (agent === null) throw new Error('The agent is not running.')
    return (await agent.organizeTabs(request)).text
  })
})
handleIpc('aster:organize:apply', ['shell'], (event) => {
  const target = deps.browserFor(event)
  return target === null ? { ok: false, reason: 'no-tabs' } : organizeSessions.apply(organizePortOnce(target))
})
handleIpc('aster:organize:undo', ['shell'], (event) => {
  const target = deps.browserFor(event)
  return target === null ? { ok: false, restored: 0 } : organizeSessions.undo(organizePortOnce(target))
})
}
