/**
 * The tabs a run opened, offered for closing from its reply.
 *
 * An agent that reads three sites leaves three tabs. Closing them is the user's decision, not the
 * end of a run's side effect, so the offer names the count and does nothing until answered. Two
 * kinds of tab are never in the offer: one the user pinned (the fixed strip is a promise to keep it)
 * and one the user took over (it stopped being the agent's at that moment).
 */
export interface RunTabsOffer {
  /** The reply the offer belongs under. A second run's offer replaces the first. */
  replyId: string
  tabIds: number[]
}

export interface RunTabCandidate {
  id: number
  openedByRun: boolean
  pinned: boolean
  /** The agent still holds it. A taken-over tab is the user's and is not offered. */
  agent: boolean
}

/** The tabs to offer, in the order they were opened. */
export function offerTabIds(candidates: readonly RunTabCandidate[]): number[] {
  return candidates
    .filter((tab) => tab.openedByRun && tab.agent && !tab.pinned)
    .map((tab) => tab.id)
}
