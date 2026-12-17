/**
 * The agent-presence IPC family: one channel, "what tabs are open and who owns them".
 *
 * Owns: `aster:agent:presence`. It is separated from `aster:agent:*` on purpose: the rest of that
 * prefix is a conversation with the running agent, while this is a snapshot of the browser the agent
 * can see. It answers from the sending window's manager, so a private window's answer never leaks into
 * a regular one.
 *
 * The snapshot carries a sequence number: one that arrives after a newer push must not overwrite it,
 * which is exactly what happens when a panel opens while the agent is changing state.
 *
 * Why this field comes through the door: `browserFor` is the per-window resolver defined inside
 * `registerIpc()`.
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { BrowserManager } from '../browser-manager'

export interface AgentPresenceIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerAgentPresenceIpc(deps: AgentPresenceIpcDeps): void {
handleIpc('aster:agent:presence', ['shell'], (event) => deps.browserFor(event)?.presenceSnapshot() ?? { seq: 0, tabs: {} })
}
