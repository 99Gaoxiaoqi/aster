/**
 * Who may touch a tab.
 *
 * The caller is a built-in conversation id (or, later, an external client id). A built-in conversation
 * may read its own agent tabs and the user's tabs across Profiles (#239); agent-owned tabs stay with
 * their owner, and a user tab the agent opened and the user took over stays out of that agent's reach.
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

/**
 * Why a private window must never be asked to open an agent tab - a defensive invariant, not a fix.
 *
 * Nothing in the product reaches this today, and that is worth writing down rather than discovering
 * twice. All three callers (agent-host, the browser router, remote tools) go through the router, whose
 * `openAgentTab` takes `front()`/`ensureRegular()` - both built on `windows.regular()`, and a private
 * window is kind 'private' (`window-registry.ts`). With no regular window the router creates one, so
 * the tab lands in an ordinary window.
 *
 * The guard still earns its three lines. If routing ever does reach a private manager, `createTab` would
 * make the tab private, every read is refused, and `router.find()` only walks regular windows - so no
 * caller could find or close that tab again, and it would hold its place in the tab count for ever.
 * A refusal at the door is the only outcome that stays recoverable, and the sentence names the way
 * out because the agent repeats it to the user.
 */
export const openTabRefusal = (input: { readonly privateMode: boolean }): string | null =>
  input.privateMode
    ? 'This window is in private mode, so an agent cannot open pages here. Leave private mode, then ask again.'
    : null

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
    // #239: a built-in conversation may read the user's tabs in every Profile, not only the active one.
    // A tab the agent opened and the user took over stays out of that agent's reach; another
    // conversation's agent tab stays out of every other conversation's reach. Private tabs are refused
    // by the tool guard before content is read, and list_tabs filters them out.
    if (actual === caller) return true
    return actual === USER_TAB_OWNER && tab.openedBy === undefined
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
