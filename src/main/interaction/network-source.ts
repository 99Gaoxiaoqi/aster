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
 * The first read fixes two things: whether collection is live (with the reason if not) and the cursor the
 * window starts from. Everything after that is re-read, because a request caused by the click arrives
 * *after* the source was created - answering `entriesAfter` from the first snapshot would report "no
 * pending requests" for exactly the window that had one.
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
  networkList(tabId: number, query: { limit?: number; afterSequence?: number }): NetworkSnapshot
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
  const first = read(reader, tabId)
  if ('error' in first) return { available: false, reason: first.error, cursor: 0, entriesAfter: () => [] }
  if (!first.available) {
    return {
      available: false,
      reason: first.reason ?? '网络采集不可用，但没给原因。',
      cursor: first.cursor,
      entriesAfter: () => []
    }
  }
  // The cursor is "what I have read", so the window starts at the newest sequence, not at zero: a
  // request from ten minutes ago must not count as this click's effect. Sequence is the collector's own
  // monotonic number - never the timestamp, whose units and origin are the collector's business.
  const cursor = Math.max(first.cursor, ...first.entries.map((entry) => entry.seq))
  return {
    available: true,
    cursor,
    entriesAfter: (sequence: number) => {
      // Re-read on every ask. A snapshot taken before the dispatch cannot see the request the click
      // caused, and "no pending requests" derived from it would be a guess dressed as a measurement.
      const fresh = read(reader, tabId, sequence)
      const entries = 'error' in fresh || !fresh.available ? first.entries : fresh.entries
      return entries.filter((entry) => entry.seq > sequence).map(asEntryLike)
    }
  }
}

/**
 * One read, or the thrown message.
 *
 * A throw is a fact about the collector - a closed tab, a failed attach - and its own sentence is better
 * than any summary this file could invent, so it travels unchanged.
 */
function read(
  reader: NetworkReader,
  tabId: number,
  afterSequence?: number
): NetworkSnapshot | { readonly error: string } {
  try {
    return reader.networkList(tabId, {
      limit: SNAPSHOT_LIMIT,
      ...(afterSequence === undefined ? {} : { afterSequence })
    })
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
