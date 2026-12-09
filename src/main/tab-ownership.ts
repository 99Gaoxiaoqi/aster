/**
 * Who may touch a tab.
 *
 * The caller is a built-in conversation id (or, later, an external client id). User-owned tabs are
 * readable only while they are the active tab; agent-owned tabs are readable only by their owner.
 * An external caller is refused unless it carries the explicit session grant.
 */

import { isRemoteWebAddress } from '../shared/remote'

export const USER_TAB_OWNER = 'user'

export type AgentTabDecision = 'ok' | 'owner-limit' | 'total-limit'

/** The identity and Profile scope a remote MCP session was granted. */
export interface ExternalGrant {
  readonly caller: string
  readonly profile: string
}

/** The record fields the access decision needs. */
export interface TabAccessFacts {
  readonly id: number
  readonly owner?: string
  readonly openedBy?: string
  readonly profileId?: string | null
  readonly private?: boolean
  readonly url?: string
}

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

export function accessFor(
  caller: string,
  tab: TabAccessFacts,
  activeId: number | null,
  grant?: ExternalGrant
): boolean {
  const actual = tab.owner === undefined || tab.owner === '' ? USER_TAB_OWNER : tab.owner
  if (!caller.startsWith('external:')) {
    // The user's active tab is a standing "look at this" gesture only when the user opened it. A tab
    // the agent opened and the user took over stays readable by the user, never by that agent.
    return actual === caller || (actual === USER_TAB_OWNER && tab.id === activeId && tab.openedBy === undefined)
  }
  if (grant === undefined || grant.caller !== caller || grant.profile !== (tab.profileId ?? '')) return false
  if (tab.private === true) return false
  if (tab.url !== undefined && tab.url !== '' && !isRemoteWebAddress(tab.url)) return false
  return actual === caller || (actual === USER_TAB_OWNER && tab.openedBy === undefined && tab.id === activeId)
}

/** The owner-only form kept for the existing agent tools and their tests. */
export function callerCanAccessTab(
  caller: string,
  owner: string | undefined,
  tabId: number,
  activeId: number | null,
  openedBy?: string
): boolean {
  return accessFor(
    caller,
    { id: tabId, ...(owner === undefined ? {} : { owner }), ...(openedBy === undefined ? {} : { openedBy }) },
    activeId
  )
}
