/**
 * Restored tabs can outlive the caller that owned them.
 *
 * A session file is written by one process and read by the next. A chat may have been deleted, the
 * previous agent process has a different pid, and an external MCP session never survives a restart.
 * The owner string is therefore untrusted historical data until it is checked against the live
 * identities of this process.
 *
 * This decision is pure so the three orphan forms can be read in one fixture, with the live controls
 * beside them, without starting Electron.
 */

import { USER_TAB_OWNER } from './tab-ownership'

export interface ReconciledOwner {
  owner: string
  openedBy?: string
  /** The owner itself was not live and was changed to user. */
  orphan: boolean
  /** Either owner or openedBy changed. */
  changed: boolean
}

/**
 * The targeted form for a session that has just ended: only the caller's own tabs change.
 *
 * This deliberately does not look at a live set. A live set answers "which identities exist now";
 * a session end answers "which tabs this caller owns". Conflating them would make the safety of
 * other tabs depend on the completeness of a set that is only refreshed at startup and chat delete.
 * `caller` is an exact owner string, never a prefix or a heuristically inferred pid.
 */
export function releaseTabOwner(
  owner: string,
  openedBy: string | undefined,
  caller: string
): ReconciledOwner {
  if (owner !== caller) {
    return openedBy === undefined
      ? { owner, orphan: false, changed: false }
      : { owner, openedBy, orphan: false, changed: false }
  }
  return reconcileTabOwner(owner, openedBy, new Set())
}

/**
 * Turn an owner that can never exist again into the user, and drop its provenance.
 *
 * `live` holds full owner strings as they exist now: the bare chat ids `browserCall` writes,
 * the current `agent:<pid>`, and any live `external:<session>`. Matching is exact.
 */
export function reconcileTabOwner(
  owner: string,
  openedBy: string | undefined,
  live: ReadonlySet<string>
): ReconciledOwner {
  const ownerLive = owner === USER_TAB_OWNER || live.has(owner)
  const openedByLive = openedBy === undefined || live.has(openedBy)
  if (ownerLive && openedByLive) {
    return openedBy === undefined
      ? { owner, orphan: false, changed: false }
      : { owner, openedBy, orphan: false, changed: false }
  }
  // A dead owner is converted to user. A live owner with dead provenance keeps its owner but loses
  // openedBy: that provenance is only useful for a hand-back, and a hand-back to a dead caller would
  // create a new orphan at the one write point that can do so.
  if (!ownerLive) return { owner: USER_TAB_OWNER, orphan: true, changed: true }
  return { owner, orphan: false, changed: true }
}
