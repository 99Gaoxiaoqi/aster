/**
 * The narrow link from site-permission handlers to the running agent host.
 *
 * Site permissions are installed on every Profile's session before a window exists, so their module
 * cannot import the composition root or reach a window. The agent host registers itself here when it
 * is constructed; the handler asks this bridge whether a webContents belongs to an agent-owned tab
 * and, if so, lets the host record the decision in the conversation.
 */
import type { BrowserNote } from '../shared/browser-note'

export interface AgentPermissionBridge {
  agentTab(contentsId: number): { id: number; profileId: string | null } | null
  note(note: BrowserNote): void
}

let active: AgentPermissionBridge | null = null

export function setAgentPermissionBridge(next: AgentPermissionBridge | null): void {
  active = next
}

export function getAgentPermissionBridge(): AgentPermissionBridge | null {
  return active
}
