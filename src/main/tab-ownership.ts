/**
 * Who may touch a tab.
 *
 * The caller is a built-in conversation id (or, later, an external client id). User-owned tabs are
 * readable only while they are the active tab; agent-owned tabs are readable only by their owner.
 * An external caller is refused here until the explicit grant path exists.
 */
export const USER_TAB_OWNER = 'user'

export type AgentTabDecision = 'ok' | 'owner-limit' | 'total-limit'

export function decideOpenAgentTab(
  owner: string,
  tabs: readonly { readonly agent: boolean; readonly owner?: string }[],
  perOwnerLimit: number,
  totalLimit: number
): AgentTabDecision {
  const agentTabs = tabs.filter((tab) => tab.agent)
  const ownerTabs = agentTabs.filter((tab) => (tab.owner ?? USER_TAB_OWNER) === owner)
  if (ownerTabs.length >= perOwnerLimit) return 'owner-limit'
  if (agentTabs.length >= totalLimit) return 'total-limit'
  return 'ok'
}

export function callerCanAccessTab(
  caller: string,
  owner: string | undefined,
  tabId: number,
  activeId: number | null,
  openedBy?: string
): boolean {
  if (caller.startsWith('external:')) return false
  const actual = owner === undefined || owner === '' ? USER_TAB_OWNER : owner
  // The user's active tab is a standing "look at this" gesture only when the user opened it. A tab
  // the agent opened and the user took over stays readable by the user, never by that agent.
  return actual === caller || (actual === USER_TAB_OWNER && tabId === activeId && openedBy === undefined)
}
