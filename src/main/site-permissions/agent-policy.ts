/**
 * #239 site-permission policy for a tab the agent opened.
 *
 * The person's remembered decision for that Profile still wins. With no remembered decision the
 * agent's tab is refused immediately and the refusal is recorded in the conversation, rather than
 * opening a native dialog the person may never see while the agent's turn waits. This is deliberately
 * conservative: automation does not silently grant a device permission the person never approved.
 */
export interface AgentSitePolicyDecision {
  readonly allowed: boolean
  readonly remembered: boolean
}

export function agentSitePolicy(remembered: boolean | null): AgentSitePolicyDecision {
  return { allowed: remembered === true, remembered: remembered !== null }
}
