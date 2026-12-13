/**
 * Compare two window-state snapshots and say which of the four classes each tab's URL pair falls into.
 *
 * The classes are the ones the release seat settled on, and the point of naming them is that only ONE of them
 * may be asserted as "the same":
 *
 *   1  written same + settled same   -> equivalent      (safe to assert)
 *   2  written differ + settled same -> normalised      (record only: two spellings became one value)
 *   3a written same + settled differ, and the sampling point differed -> sampling (fix the sampling)
 *   3b written same + settled differ, sampling identical -> uncertain  (report; never call it equivalent)
 *   4  written differ + settled differ -> input-difference (record only)
 *
 * `sampledAt` is what separates 3a from 3b: if the two runs read the value at different moments, the difference
 * may be the probe rather than the product. Without that field the honest answer is "uncertain", not "same".
 */

type TabSnapshot = { urlWritten?: string | null; urlSettled?: string | null; url?: string | null }

type Settle = { waitedMs?: number; polls?: number }

type Snapshot = {
  scenario?: { tabs?: TabSnapshot[]; settle?: Settle }
  tabs?: TabSnapshot[]
  settle?: Settle
  elements?: Record<string, unknown>
}

const readTab = (
  tab: TabSnapshot | undefined
): { written: string | null; settled: string | null; settledExplicit: boolean } => ({
  written: tab?.urlWritten ?? tab?.url ?? null,
  settled: tab?.urlSettled ?? tab?.url ?? null,
  // False when the settled value was invented from `url` or `urlWritten`: such a tab can describe an input,
  // but it cannot testify that two runs settled on the same place.
  settledExplicit: tab?.urlSettled !== undefined && tab?.urlSettled !== null
})

const sampledAt = (state: Snapshot): Settle | null => state?.scenario?.settle ?? state?.settle ?? null

export const classifyTab = (before: TabSnapshot | undefined, after: TabSnapshot | undefined): string => {
  const a = readTab(before)
  const b = readTab(after)
  if (!a.settledExplicit || !b.settledExplicit) {
    // Same reason class 1 needs both halves: a value that was filled in from the other field is not evidence.
    return a.written === b.written && a.settled === b.settled ? 'settled-fallback' : 'input-difference'
  }
  if (a.written === b.written && a.settled === b.settled) return 'equivalent'
  if (a.written !== b.written && a.settled === b.settled) return 'normalised'
  if (a.written === b.written && a.settled !== b.settled) return 'sampling-or-uncertain'
  return 'input-difference'
}

/** Rects and styles are plain numbers and strings: equal or not, no classes needed. */
const flatten = (value: unknown, prefix: string, out: Map<string, unknown>): Map<string, unknown> => {
  if (value === null || typeof value !== 'object') {
    out.set(prefix, value)
    return out
  }
  for (const [key, child] of Object.entries(value)) flatten(child, prefix === '' ? key : `${prefix}.${key}`, out)
  return out
}

export const compareStates = (before: Snapshot, after: Snapshot) => {
  // Key order is not a fact about the sampling point: compare the two fields that describe it.
  const sameSampling = (() => {
    const left = sampledAt(before)
    const right = sampledAt(after)
    if (left === null && right === null) return true
    if (left === null || right === null) return false
    return left.waitedMs === right.waitedMs && left.polls === right.polls
  })()
  const beforeTabs = before?.scenario?.tabs ?? before?.tabs ?? []
  const afterTabs = after?.scenario?.tabs ?? after?.tabs ?? []
  const count = Math.max(beforeTabs.length, afterTabs.length)

  const tabs = []
  for (let i = 0; i < count; i += 1) {
    const kind = classifyTab(beforeTabs[i], afterTabs[i])
    tabs.push({
      index: i,
      kind: kind === 'sampling-or-uncertain' ? (sameSampling ? 'uncertain' : 'sampling') : kind,
      before: readTab(beforeTabs[i]),
      after: readTab(afterTabs[i])
    })
  }

  // Geometry is compared separately and never folded into the URL classes.
  const left = flatten(before?.elements ?? {}, '', new Map())
  const right = flatten(after?.elements ?? {}, '', new Map())
  const elementDiffs = []
  const keys = new Set([...left.keys(), ...right.keys()])
  for (const key of keys) {
    const beforeValue = left.get(key)
    const afterValue = right.get(key)
    if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) {
      elementDiffs.push({ key, before: beforeValue, after: afterValue })
    }
  }

  const comparedAnything = tabs.length > 0 || elementDiffs.length > 0 || left.size > 0 || right.size > 0
  const uncertain = tabs.filter((tab) => tab.kind === 'uncertain')
  // A pair whose settled value was invented cannot be asserted either; listing only `uncertain` would make that
  // refusal invisible to anyone who checks this array instead of `equivalent`.
  const cannotAssert = tabs.filter((tab) => tab.kind === 'uncertain' || tab.kind === 'settled-fallback')
  return {
    /** True when the pair had nothing to compare; equivalent is forced false in that case. */
    empty: !comparedAnything,
    tabs,
    elementDiffs,
    /** Only this shape may be written as "the two states are equivalent". */
    equivalent:
      comparedAnything && tabs.every((tab) => tab.kind === 'equivalent') && elementDiffs.length === 0,
    /** Anything here must be reported, never smoothed over. */
    mustReport: cannotAssert.map((tab) => tab.index),
    /**
     * Both reasons a pair cannot be asserted, in one place: the tabs that refused, and whether there was
     * nothing to compare at all. `mustReport` cannot carry the second one - an empty pair has no tab index.
     */
    blocked: { tabs: cannotAssert.map((tab) => tab.index), empty: !comparedAnything },
    /** Why each tab was not called equivalent, in the tab's own words rather than the reader's guess. */
    reasons: tabs.filter((tab) => tab.kind !== 'equivalent').map((tab) => ({ index: tab.index, kind: tab.kind }))
  }
}
