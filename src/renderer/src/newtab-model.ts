/**
 * What the new-tab page shows, and - more importantly - what it refuses to show.
 *
 * The rule that shapes this whole file: **a block with nothing in it is not rendered at all.** An empty
 * "Recent" heading is worse than no heading, because it reads as a feature that is broken rather than a list
 * that is empty. That is not a styling preference; it is the difference between "you have not closed anything
 * yet" and "this part of the page does not work".
 *
 * Three blocks, in the order a person needs them:
 *
 *   recent     what they just closed. The most likely reason someone opens a new tab is that they closed
 *              something by accident.
 *   frequent   where they actually go, ordered by the existing ranking (`history-rank`), not by a new one.
 *   starters   three fixed entries - only when the other two are empty. On a fresh profile the page would
 *              otherwise be blank, and a blank page is the one thing a start page must never be.
 *
 * Pure, and free of HTML: the same model can be rendered by a React view or by the main process, which matters
 * today because the new-tab document is served from `src/main` and the shape has to be right before either
 * side gets to draw it.
 */

export interface NewtabEntry {
  url: string
  title: string
}

export interface FrequentEntry extends NewtabEntry {
  visitCount: number
}

export interface NewtabInput {
  /** Most recently closed first, as the tab stack holds it. */
  closed: readonly NewtabEntry[]
  /** Ranked by the history store; this module does not re-rank. */
  frequent: readonly FrequentEntry[]
}

export interface NewtabBlock<T> {
  kind: 'recent' | 'frequent' | 'starters'
  titleKey: string
  items: readonly T[]
}

export interface NewtabModel {
  /** Only the blocks that have something in them. An empty array means "draw nothing". */
  blocks: ReadonlyArray<NewtabBlock<NewtabEntry>>
  /** True when the page is showing starters because there is nothing personal yet. */
  firstRun: boolean
}

/** How many rows a block may hold: enough to be useful, few enough to stay above the fold. */
export const NEWTAB_RECENT_LIMIT = 6
export const NEWTAB_FREQUENT_LIMIT = 6

/**
 * Fixed entries for a profile with no history.
 *
 * They are internal pages on purpose - every one of them works offline and none of them is a suggestion about
 * what the person should read, which a browser has no business making.
 */
export const STARTERS: readonly NewtabEntry[] = [
  { url: 'aster://history', title: 'History' },
  { url: 'aster://bookmarks', title: 'Bookmarks' },
  { url: 'aster://newtab', title: 'New tab' }
]

const clean = (entry: NewtabEntry): NewtabEntry | null => {
  const url = entry.url.trim()
  if (url === '') return null
  const title = entry.title.trim()
  // A row with no title reads as its address: an empty label looks like a broken row, not like a page that
  // never set a title.
  return { url, title: title === '' ? url : title }
}

/**
 * Builds the page.
 *
 * Starters appear only when there is nothing personal to show. Showing them *alongside* history would be
 * filler competing with the thing the person actually wants, and it is the most common way a start page turns
 * into a advertisement for itself.
 */
export const buildNewtab = (input: NewtabInput): NewtabModel => {
  const seen = new Set<string>()

  const recent: NewtabEntry[] = []
  for (const entry of input.closed) {
    if (recent.length >= NEWTAB_RECENT_LIMIT) break
    const cleaned = clean(entry)
    if (cleaned === null || seen.has(cleaned.url)) continue
    seen.add(cleaned.url)
    recent.push(cleaned)
  }

  const frequent: NewtabEntry[] = []
  for (const entry of input.frequent) {
    if (frequent.length >= NEWTAB_FREQUENT_LIMIT) break
    const cleaned = clean(entry)
    if (cleaned === null) continue
    // A site that is both just-closed and frequent belongs in "recent": repeating it in two blocks makes the
    // page look padded, and the recent one is the more specific answer.
    if (seen.has(cleaned.url)) continue
    seen.add(cleaned.url)
    frequent.push(cleaned)
  }

  const blocks: Array<NewtabBlock<NewtabEntry>> = []
  if (recent.length > 0) blocks.push({ kind: 'recent', titleKey: 'newtab.recent', items: recent })
  if (frequent.length > 0) blocks.push({ kind: 'frequent', titleKey: 'newtab.frequent', items: frequent })

  const firstRun = blocks.length === 0
  if (firstRun) blocks.push({ kind: 'starters', titleKey: 'newtab.starters', items: STARTERS })

  return { blocks, firstRun }
}
