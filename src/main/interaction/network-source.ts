/**
 * The bridge from the network collector (#63) to the judge's `NetworkSource` port.
 *
 * `effect.ts` deliberately knows nothing about CDP, Electron or the collector: it takes a port and
 * answers "what did this action do". This file is the one adapter between them, and it exists so the
 * adapter - not the judge - owns the two things the judge must never fake:
 *
 *   - **Availability is a fact with a reason.** `list` already answers `available:false` plus why when
 *     the debugger is attached but `Network.enable` never answered. That sentence is passed through
 *     verbatim; an empty entry list on top of it would read as "the page sent nothing".
 *   - **A throw is a reason too.** `list` throws when the tab is gone or attach failed outright. Turning
 *     that into an empty source would be the same silent degradation from the other side, so it becomes
 *     `available:false` with the thrown message.
 *
 * The read is a snapshot: the collector's ring is ordered by sequence, and a settle window asks the same
 * "what arrived after `since`" several times. Reading once keeps answers consistent within one window and
 * keeps a 300 ms poll from re-walking the ring five times.
 */

import type { NetworkEntryLike, NetworkSource } from './effect'

/** The part of `NetworkListResult` this adapter reads. */
export interface NetworkSnapshot {
  readonly available: boolean
  readonly reason?: string
  readonly cursor: number
  readonly entries: ReadonlyArray<{
    readonly seq: number
    readonly requestId: string
    readonly method: string
    readonly url: string
    readonly status: number | null
    readonly type?: string
    readonly ts?: string
  }>
}

/** The part of the browser router this adapter calls. */
export interface NetworkReader {
  networkList(tabId: number, query: { limit?: number }): NetworkSnapshot
}

const asEntryLike = (entry: NetworkSnapshot['entries'][number]): NetworkEntryLike => ({
  requestId: entry.requestId,
  method: entry.method,
  url: entry.url,
  ...(entry.status === null ? {} : { status: entry.status }),
  ...(entry.type === undefined ? {} : { resourceType: entry.type }),
  ts: entry.ts === undefined ? 0 : Date.parse(entry.ts)
})

/** Enough to see every kept request; the ring holds 500 and one page holds at most 200. */
const SNAPSHOT_LIMIT = 200

export function networkSourceOf(reader: NetworkReader, tabId: number): NetworkSource {
  let snapshot: NetworkSnapshot
  try {
    snapshot = reader.networkList(tabId, { limit: SNAPSHOT_LIMIT })
  } catch (error) {
    return {
      available: false,
      reason: error instanceof Error ? error.message : String(error),
      cursor: 0,
      entriesAfter: () => []
    }
  }
  if (!snapshot.available) {
    return {
      available: false,
      ...(snapshot.reason === undefined ? {} : { reason: snapshot.reason }),
      cursor: snapshot.cursor,
      entriesAfter: () => []
    }
  }
  const indexed = snapshot.entries.map((entry) => ({ seq: entry.seq, entry }))
  // The cursor is "what I have read", so the window starts at the newest sequence, not at zero: a
  // request from ten minutes ago must not count as this click's effect. Sequence is the collector's own
  // monotonic number - never the timestamp, whose units and origin are the collector's business.
  const cursor = Math.max(snapshot.cursor, ...indexed.map(({ seq }) => seq))
  return {
    available: true,
    cursor,
    entriesAfter: (sequence: number) =>
      indexed.filter(({ seq }) => seq > sequence).map(({ entry }) => asEntryLike(entry))
  }
}
