/**
 * Finding a tab by typing part of its title or address.
 *
 * The palette already searches actions; a browser whose palette cannot find a tab makes the user switch
 * windows, which is the thing they were avoiding by opening the palette.
 *
 * Kept pure and outside the component because the ranking is the part that can be wrong in ways nobody
 * notices: an exact prefix that lands below a substring match reads as "search does not work".
 *
 * Ranking, in order: title starts with the query, address host starts with it, title contains it,
 * address contains it. Ties keep the tab strip's order, so the result is stable between keystrokes -
 * a list that reorders while you type is a list you cannot press Enter on.
 */

export interface SearchableTab {
  readonly id: number
  readonly title: string
  readonly displayUrl: string
  readonly url: string
}

const normalize = (value: string): string => value.toLowerCase().trim()

/** The address as a person reads it. `displayUrl` is what the address bar shows; `url` is the truth. */
const addressOf = (tab: SearchableTab): string => (tab.displayUrl !== '' ? tab.displayUrl : tab.url)

export const matchTabs = <T extends SearchableTab>(query: string, tabs: readonly T[], limit = 5): T[] => {
  const needle = normalize(query)
  if (needle === '') return []

  const scored: Array<{ tab: T; score: number; index: number }> = []
  for (const [index, tab] of tabs.entries()) {
    const title = normalize(tab.title)
    const address = normalize(addressOf(tab))

    let score = 0
    if (title.startsWith(needle)) score = 4
    else if (address.startsWith(needle)) score = 3
    else if (title.includes(needle)) score = 2
    else if (address.includes(needle)) score = 1
    // An agent tab with no title yet still has an address; one with neither is not searchable.
    if (score === 0) continue

    scored.push({ tab, score, index })
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.slice(0, Math.max(0, limit)).map((entry) => entry.tab)
}

/** The label for a row: the title, with the address beside it when the title says nothing useful. */
export const tabRowLabel = (
  tab: SearchableTab,
  t: (key: string) => string
): { title: string; detail: string } => {
  const title = tab.title.trim() === '' ? t('palette.untitledTab') : tab.title.trim()
  return { title, detail: addressOf(tab) }
}
