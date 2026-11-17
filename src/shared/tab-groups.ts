/**
 * Grouping tabs by what they are for.
 *
 * This is a *view* over the tab list, not a rearrangement of it: every tab appears exactly once, in the
 * order it already had, under a heading that says what the page is for. That distinction matters because
 * the failure modes are different. A view that loses a tab is a bug the person notices immediately ("my tab
 * is gone"); a view that reorders is a bug they cannot describe ("the list keeps moving").
 *
 * Two deliberate limits:
 *
 *   The classifier reads the url only. Not the title, not history, not the network. A rule that needs a
 *   request cannot run in an offline test, and a rule that needs history cannot run on the first visit -
 *   which is exactly when a tab has nowhere to go.
 *
 *   There are seven purposes and one of them is "everything else". A taxonomy that grows a category per
 *   site becomes a list nobody can predict; a taxonomy with no fallback drops tabs. Seven rules that fit
 *   in one screen are worth more than a perfect classifier that cannot be explained.
 */

export type TabPurpose = 'code' | 'docs' | 'work' | 'social' | 'shopping' | 'media' | 'other'

/**
 * The order the groups appear in. Fixed, not by recency: a list that reorders itself while someone is
 * reading it is worse than a list in a slightly wrong order.
 */
export const PURPOSE_ORDER: readonly TabPurpose[] = ['code', 'docs', 'work', 'social', 'shopping', 'media', 'other']

/** The heading for each purpose. English, like the rest of the sidebar ("Your tabs", "History"). */
export const PURPOSE_LABEL: Readonly<Record<TabPurpose, string>> = {
  code: 'Code',
  docs: 'Docs',
  work: 'Work',
  social: 'Social',
  shopping: 'Shopping',
  media: 'Media',
  // Not "Other": that reads like a bin. This one means "the rules do not cover it yet", and the count
  // beside it is the part that cannot lie.
  other: 'Unsorted'
}

export interface GroupableTab {
  readonly url: string
}

export interface TabGroup<T extends GroupableTab> {
  readonly purpose: TabPurpose
  readonly label: string
  /** `Code 4` - the heading and its count. A heading without a count is a claim nobody can check. */
  readonly heading: string
  readonly tabs: readonly T[]
}

/** Hosts that identify a purpose on their own. Matched as `host === entry` or `host.endsWith('.' + entry)`. */
const HOSTS: ReadonlyArray<readonly [TabPurpose, readonly string[]]> = [
  [
    'code',
    ['github.com', 'gitlab.com', 'bitbucket.org', 'stackoverflow.com', 'npmjs.com', 'crates.io']
  ],
  [
    'docs',
    ['readthedocs.io', 'developer.mozilla.org', 'docs.python.org', 'devdocs.io', 'learn.microsoft.com']
  ],
  [
    'work',
    ['mail.google.com', 'calendar.google.com', 'notion.so', 'slack.com', 'feishu.cn', 'larksuite.com', 'linear.app']
  ],
  ['social', ['x.com', 'twitter.com', 'weibo.com', 'reddit.com', 'zhihu.com', 'bsky.app', 'threads.net']],
  ['shopping', ['taobao.com', 'tmall.com', 'jd.com', 'pinduoduo.com', 'amazon.com', 'amazon.co.uk', 'amazon.co.jp', 'amazon.cn', 'ebay.com']],
  ['media', ['youtube.com', 'youtu.be', 'bilibili.com', 'spotify.com', 'netflix.com', 'vimeo.com', 'twitch.tv']]
]

/**
 * Path shapes that identify a purpose regardless of host: a `/docs/` page is documentation on any site,
 * and a `/pull/` page is code work on any forge.
 */
const PATHS: ReadonlyArray<readonly [TabPurpose, RegExp]> = [
  ['code', /\/(blob|pull|issues|commit|merge_requests|tree)\//i],
  ['docs', /(^|\/)(docs?|documentation|manual|reference|api)\//i]
]

/** A host prefix that means documentation, e.g. `docs.github.com`, `developer.apple.com`. */
const DOC_HOST_PREFIX = /^(docs?|developer|devdocs|learn)\./i

const parse = (raw: string): { host: string; path: string } | null => {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return { host: url.hostname.toLowerCase().replace(/^www\./, ''), path: url.pathname }
  } catch {
    return null
  }
}

const hostMatches = (host: string, candidate: string): boolean => host === candidate || host.endsWith(`.${candidate}`)

/**
 * What a url is for. Unknown, unparsable and internal urls are `other`, never guessed: a wrong guess moves
 * someone's tab into a section they did not ask for, and they have no way to say "no, that one is work".
 */
export const classifyTab = (raw: string): TabPurpose => {
  const parts = parse(raw)
  if (parts === null) return 'other'

  for (const [purpose, pattern] of PATHS) {
    if (pattern.test(parts.path)) return purpose
  }
  if (parts.path.toLowerCase().endsWith('.pdf')) return 'docs'
  // Before the host table, not after: `docs.github.com` ends with a forge host, so asking "is this a forge"
  // first answers "code" and the documentation subdomain never gets a say.
  if (DOC_HOST_PREFIX.test(parts.host)) return 'docs'
  for (const [purpose, hosts] of HOSTS) {
    if (hosts.some((candidate) => hostMatches(parts.host, candidate))) return purpose
  }
  return 'other'
}

/**
 * The tab list, cut into sections.
 *
 * Order inside a section is the order it arrived in, and sections with no tabs are left out: an empty
 * "Shopping" heading is a row that says nothing and pushes the tabs that do exist further down.
 */
export const groupTabs = <T extends GroupableTab>(tabs: readonly T[]): TabGroup<T>[] => {
  const buckets = new Map<TabPurpose, T[]>()
  for (const tab of tabs) {
    const purpose = classifyTab(tab.url)
    const bucket = buckets.get(purpose)
    if (bucket) bucket.push(tab)
    else buckets.set(purpose, [tab])
  }

  const groups: TabGroup<T>[] = []
  for (const purpose of PURPOSE_ORDER) {
    const bucket = buckets.get(purpose)
    if (bucket && bucket.length > 0) {
      const label = PURPOSE_LABEL[purpose]
      groups.push({ purpose, label, heading: `${label} ${bucket.length}`, tabs: bucket })
    }
  }
  return groups
}

/** Why the list is flat. Each reason is something the renderer can say out loud, or stay silent about. */
export type FlatReason = 'fewer-than-two' | 'single-purpose' | 'inconsistent'

/**
 * What the renderer should draw. A discriminated union rather than a boolean, because "do not group" has
 * three different meanings and one of them is a defect report:
 *
 *   fewer-than-two  a heading over one tab says nothing
 *   single-purpose  every tab is the same purpose; a heading is the flat list plus a row of pixels
 *   inconsistent    the sections did not add back up to the input - draw flat and say so, never draw a
 *                   list that is missing a tab
 */
export type TabLayout<T extends GroupableTab> =
  | { readonly mode: 'flat'; readonly reason: FlatReason }
  | { readonly mode: 'grouped'; readonly groups: readonly TabGroup<T>[] }

/**
 * The decision, as a value.
 *
 * The classifier is injectable for one reason: the `inconsistent` branch cannot be reached with the real
 * one, and an unreachable branch is a branch nobody has ever seen work. A test passes a classifier that
 * returns a purpose outside the taxonomy and requires the flat fallback.
 */
export const planTabGroups = <T extends GroupableTab>(
  tabs: readonly T[],
  classify: (url: string) => TabPurpose = classifyTab
): TabLayout<T> => {
  if (tabs.length < 2) return { mode: 'flat', reason: 'fewer-than-two' }

  const buckets = new Map<string, T[]>()
  for (const tab of tabs) {
    const purpose = classify(tab.url)
    const bucket = buckets.get(purpose)
    if (bucket) bucket.push(tab)
    else buckets.set(purpose, [tab])
  }

  const groups: TabGroup<T>[] = []
  let counted = 0
  for (const purpose of PURPOSE_ORDER) {
    const bucket = buckets.get(purpose)
    if (bucket && bucket.length > 0) {
      const label = PURPOSE_LABEL[purpose]
      groups.push({ purpose, label, heading: `${label} ${bucket.length}`, tabs: bucket })
      counted += bucket.length
    }
  }

  // A purpose outside the taxonomy is dropped by the loop above. That is a bug in a classifier, not a tab
  // to hide: the count is the check, and the flat list is the safe answer.
  if (counted !== tabs.length) return { mode: 'flat', reason: 'inconsistent' }
  if (groups.length < 2) return { mode: 'flat', reason: 'single-purpose' }
  return { mode: 'grouped', groups }
}

/** Whether grouping is worth doing at all. Kept as a boolean for callers that only need the yes or no. */
export const worthGrouping = <T extends GroupableTab>(tabs: readonly T[]): boolean =>
  planTabGroups(tabs).mode === 'grouped'
