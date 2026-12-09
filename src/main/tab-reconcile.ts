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
  orphan: boolean
}

/**
 * Turn an owner that can never exist again into the user, and drop its provenance.
 *
 * `live` contains the full owner strings that exist now: `chat:<id>`, the current
 * `agent:<pid>`, and any live `external:<session>`. An owner is live only by exact match. A live
 * owner is left alone; only an orphan is converted. The caller must not pass a prefix or a
 * heuristically inferred pid.
 */
export function reconcileTabOwner(
  owner: string,
  openedBy: string | undefined,
  live: ReadonlySet<string>
): ReconciledOwner {
  if (owner === USER_TAB_OWNER || live.has(owner)) {
    return openedBy === undefined ? { owner, orphan: false } : { owner, openedBy, orphan: false }
  }
  return { owner: USER_TAB_OWNER, orphan: true }
}
