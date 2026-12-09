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
import { normalizeTabOwner } from './tab-owner'

export interface ReconciledOwner {
  owner: string
  openedBy?: string
  /** The owner itself was not live and was changed to user. */
  orphan: boolean
  /** Either owner or openedBy changed. */
  changed: boolean
}

/**
 * Turn an owner that can never exist again into the user, and drop its provenance.
 *
 * `live` contains the full owner strings that exist now: `chat:<id>` (the same spelling
 * `browserCall` writes), the current `agent:<pid>`, and any live `external:<session>`. An owner is
 * live only by exact match. A live owner is left alone; only an orphan is converted. The caller must not pass a prefix or a
 * heuristically inferred pid.
 */
export function reconcileTabOwner(
  owner: string,
  openedBy: string | undefined,
  live: ReadonlySet<string>
): ReconciledOwner {
  const canonicalOwner = normalizeTabOwner(owner, live)
  const canonicalOpenedBy = openedBy === undefined ? undefined : normalizeTabOwner(openedBy, live)
  const ownerLive = canonicalOwner === USER_TAB_OWNER || live.has(canonicalOwner)
  const openedByLive = canonicalOpenedBy === undefined || live.has(canonicalOpenedBy)
  const canonicalChanged = canonicalOwner !== owner || canonicalOpenedBy !== openedBy
  if (ownerLive && openedByLive) {
    return canonicalOpenedBy === undefined
      ? { owner: canonicalOwner, orphan: false, changed: canonicalChanged }
      : { owner: canonicalOwner, openedBy: canonicalOpenedBy, orphan: false, changed: canonicalChanged }
  }
  // A dead owner is converted to user. A live owner with dead provenance keeps its owner but loses
  // openedBy: that provenance is only useful for a hand-back, and a hand-back to a dead caller would
  // create a new orphan at the one write point that can do so.
  if (!ownerLive) return { owner: USER_TAB_OWNER, orphan: true, changed: true }
  return { owner: canonicalOwner, orphan: false, changed: true }
}
