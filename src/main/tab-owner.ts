/**
 * The one spelling of a tab owner.
 *
 * A chat id is stored as `chat:<id>`, an ownerless agent call as `agent:<pid>`, and an external MCP
 * session as `external:<session>`. The agent process writes the same values through these helpers;
 * the reconcile path normalizes old bare chat ids before comparing them with the live set. No caller
 * should concatenate these prefixes by hand.
 */

export const CHAT_OWNER_PREFIX = 'chat:'
export const AGENT_OWNER_PREFIX = 'agent:'
export const EXTERNAL_OWNER_PREFIX = 'external:'

export function ownerForChat(id: string): string {
  return `${CHAT_OWNER_PREFIX}${id}`
}

export function ownerForAgent(pid: number): string {
  return `${AGENT_OWNER_PREFIX}${pid}`
}

export function ownerForExternal(sessionId: string): string {
  return `${EXTERNAL_OWNER_PREFIX}${sessionId}`
}

/** Turn a legacy bare chat id into the canonical spelling when that chat still exists. */
export function normalizeTabOwner(owner: string, live: ReadonlySet<string>): string {
  if (
    owner === 'user' ||
    owner.startsWith(CHAT_OWNER_PREFIX) ||
    owner.startsWith(AGENT_OWNER_PREFIX) ||
    owner.startsWith(EXTERNAL_OWNER_PREFIX)
  ) {
    return owner
  }
  const canonical = ownerForChat(owner)
  return live.has(canonical) ? canonical : owner
}
