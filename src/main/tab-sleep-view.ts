/**
 * The sleep planner's own description of a tab, taken off a record.
 *
 * `tab-sleep.ts` decides which background tabs should sleep and what they must come back to; it takes a
 * `SleepCandidate`, which is a plain shape, not a record. Building that shape was the last piece of the
 * sleep path still inside `BrowserManager` (#133): the policy, the plan and the "is it asleep already"
 * check had all moved out, while this mapping stayed in the composition root only because it reads
 * `this.tabs`.
 *
 * Two decisions are kept exactly as they were when this was a method:
 *
 *   - the url is `suspendedUrl ?? getURL()`, and `suspended` is `suspendedUrl !== null`. A sleeping tab
 *     must come back to the page it was on, not to whatever its renderer would load now - that is the
 *     difference between "the tab remembered" and "the tab forgot".
 *   - "pinned" is answered by the caller's pinned-url list, not by `record.pinned`. Those are two
 *     different questions (a tile strip versus the sleep policy), and answering it from the record would
 *     change which tabs sleep.
 *
 * One deliberate change, stated because it is a change and not a tidy-up: the pinned list is now read
 * ONCE per call, where the method read `this.pinnedUrls?.()` once per tab inside the `map`. The values
 * are identical; the reads are one snapshot instead of N reads that could straddle a change.
 *
 * Structural, like `WakeRecord` in `tab-wake.ts`: a `TabRecord` fits without the manager exporting its
 * private shape.
 */

import type { SleepCandidate } from './tab-sleep'

/** The part of a tab record this module reads. */
export interface SleepCandidateRecord {
  readonly id: number
  readonly agent: boolean
  readonly url: string
  /** Epoch milliseconds of the last time a person or an agent looked at this tab. */
  readonly lastActiveAt: number
  /** The page a sleeping tab will return to; `null` while the tab is awake. */
  readonly suspendedUrl: string | null
  readonly view: {
    readonly webContents: {
      getURL(): string
    }
  }
}

/**
 * The planner's input for every tab in `records`.
 *
 * `activeId` is passed in rather than read from a manager: the caller already has it, and a second reader
 * of "which tab is in front" is how the plan and the window drift apart.
 */
export const sleepCandidatesOf = (
  records: Iterable<SleepCandidateRecord>,
  activeId: number | null,
  pinnedUrls: readonly string[]
): SleepCandidate[] =>
  [...records].map((record) => ({
    id: String(record.id),
    // The page a sleeping tab returns to, not the one its renderer would load now.
    url: record.suspendedUrl ?? record.view.webContents.getURL(),
    suspended: record.suspendedUrl !== null,
    pinned: pinnedUrls.includes(record.suspendedUrl ?? record.url),
    active: record.id === activeId,
    agent: record.agent,
    lastActiveAt: record.lastActiveAt
  }))
