/**
 * The one spelling of a tab owner.
 *
 * A chat owner is the bare chat id (the historical product spelling), an ownerless agent call is
 * `agent:<pid>`, and an external MCP session is `external:<session>`. The agent process writes the
 * same values through these helpers. No caller should concatenate these prefixes by hand.
 */

export const AGENT_OWNER_PREFIX = 'agent:'
export const EXTERNAL_OWNER_PREFIX = 'external:'

export function ownerForChat(id: string): string {
  return id
}

export function ownerForAgent(pid: number): string {
  return `${AGENT_OWNER_PREFIX}${pid}`
}

export function ownerForExternal(sessionId: string): string {
  return `${EXTERNAL_OWNER_PREFIX}${sessionId}`
}
