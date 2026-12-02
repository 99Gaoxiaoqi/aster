/**
 * Applying a presence snapshot, as a rule rather than as three lines inside a Zustand setter.
 *
 * A snapshot answering "what is the state now" can arrive after a newer push - that is what a panel opening
 * during a run produces - and applying it would move the strip backwards: a tab would go from Working to Ready
 * with nothing having happened. The sequence number is the only thing that orders two snapshots, so this is where
 * it is compared.
 *
 * Pure and dependency-free so the rule can be tested without a renderer or a browser.
 */
export interface PresenceView {
  state: string
  holder: string
  canStartRound: boolean
  label: string
}

export interface PresenceState {
  seq: number
  tabs: Record<number, PresenceView>
}

/** The state to keep, or null when the incoming snapshot is not newer than what is already there. */
export const applyPresenceSnapshot = (current: PresenceState, incoming: PresenceState): PresenceState | null =>
  incoming.seq <= current.seq ? null : { seq: incoming.seq, tabs: incoming.tabs }
