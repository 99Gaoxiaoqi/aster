/**
 * Turning tab records into the view the wake budget reasons about.
 *
 * This exists because the mapping is where the bug was, twice, and both bugs were invisible: the wake budget
 * was correct and its tests were green while the call site told it something false.
 *
 *   1. `pinned: false` for every tab, so "a pinned tab is never suspended" was a rule that existed only in
 *      tests.
 *   2. `pinned: pinnedUrls.includes(record.suspendedUrl ?? '')`. An *awake* tab has `suspendedUrl === null`,
 *      so the comparison was `includes('')`, which is false for every real pin - meaning the fix for the
 *      first bug did nothing at all. Found by Susan reading the line, not by a test.
 *
 * A tab's url is the one it was suspended at, or the one it is on now. Both are the same page; neither is
 * the empty string.
 */

export interface WakeRecord {
  readonly id: number
  readonly agent: boolean
  /** The url the tab was asleep at, or null when it is awake. */
  readonly suspendedUrl: string | null
  /** The url the tab is on now. May lag the live page by a navigation, which is fine for this question. */
  readonly url: string
  readonly lastActiveAt: number
}

export interface WakeTabView {
  readonly id: string
  readonly agent: boolean
  readonly awake: boolean
  readonly lastActiveAt: number
  readonly pinned: boolean
}

/** The page a record is about, asleep or awake - never the empty string by accident. */
export const recordUrl = (record: WakeRecord): string => record.suspendedUrl ?? record.url

/**
 * Which records are pinned, compared on the whole url.
 *
 * A pin is a url the person said "keep this". Comparing origins would protect every page of a pinned site;
 * comparing the exact url protects what was actually pinned and nothing else, which is the promise the
 * interface makes ("固定此页").
 */
export const wakeTabView = (records: readonly WakeRecord[], pinnedUrls: readonly string[]): WakeTabView[] => {
  // An empty string is not a page, on either side of the comparison. Without this, a tab whose url is
  // momentarily empty matched a list that happened to contain an empty entry - which is the same
  // "comparison that always answers" shape that made the previous version silently useless.
  const pins = pinnedUrls.filter((url) => url.trim() !== '')
  return records.map((record) => {
    const url = recordUrl(record)
    return {
      id: String(record.id),
      agent: record.agent,
      awake: record.suspendedUrl === null,
      lastActiveAt: record.lastActiveAt,
      pinned: url !== '' && pins.includes(url)
    }
  })
}
