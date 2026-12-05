/**
 * Which activity rows a page should show, and nothing else.
 *
 * Kept separate from `activity-page.ts` on purpose: that file renders html and belongs to whoever owns the
 * page, while this is the one decision inside it that can be wrong without looking wrong. A page that
 * filters everything away looks exactly like a log with nothing in it, so the rule lives where a test can
 * call it directly.
 *
 * Two properties, both about not losing rows silently:
 *
 *   An unknown kind is *no filter*, not *no results*. `?kind=tools` (a typo, or an old bookmark) must fall
 *   back to showing everything; treating it as an empty set turns a typo into "nothing happened today".
 *
 *   An empty query is no filter, including whitespace only. Trimming happens here so the caller does not
 *   have to remember whether `"   "` means "search for spaces".
 */

import type { ActivityEntry, ActivityKind } from './activity-log'

export const ACTIVITY_KINDS: readonly ActivityKind[] = ['tool', 'navigate', 'permission', 'download']

/**
 * Sites never recorded, on top of the user's own exclusions.
 *
 * The list is the narrow set where a visit itself is the sensitive fact: money,
 * passwords, health portals, and the adult sites nobody wants in a log. Paths
 * are matched separately because sign-in and checkout pages are the same fact
 * on a site that is otherwise ordinary.
 */
const SENSITIVE_HOSTS: readonly string[] = [
  'paypal.com', 'alipay.com', 'wise.com', 'stripe.com', 'venmo.com', 'revolut.com',
  'chase.com', 'wellsfargo.com', 'bankofamerica.com', 'citi.com', 'hsbc.com', 'barclays.co.uk',
  'americanexpress.com', 'capitalone.com', 'schwab.com', 'fidelity.com', 'vanguard.com',
  'robinhood.com', 'coinbase.com', 'binance.com', 'icbc.com.cn', 'ccb.com', 'abchina.com',
  'boc.cn', 'bankcomm.com', 'cmbchina.com', 'psbc.com', 'spdb.com.cn', 'dbs.com', 'ocbc.com',
  'uob.com.sg', 'mybank.cn', 'pay.weixin.qq.com', 'tenpay.com',
  '1password.com', 'bitwarden.com', 'lastpass.com', 'dashlane.com',
  'accounts.google.com', 'myaccount.google.com', 'appleid.apple.com', 'account.apple.com',
  'login.microsoftonline.com', 'login.live.com', 'passport.baidu.com',
  'mychart.com', 'patientportal.com',
  'pornhub.com', 'xvideos.com', 'xnxx.com', 'xhamster.com', 'onlyfans.com', 'chaturbate.com'
]

const SENSITIVE_HOST_WORDS = /(^|[.-])(bank|banking|ebank|netbank|onlinebanking|patient|health-portal)([.-]|$)/
const SENSITIVE_PATHS = /^\/(login|signin|sign-in|sign_in|logon|auth|oauth2?|sso|checkout|payment|pay|billing|wallet|password|account\/security)(\/|$)/i

/** The host a URL names, with `www.` dropped; empty when the URL does not parse. */
export const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

const matchesSite = (host: string, site: string): boolean =>
  host === site || host.endsWith(`.${site}`)

/** A site list entry reduced to a bare host, so `https://Example.com/x` and `example.com` are one site. */
export const normalizeSiteInput = (input: string): string => {
  const trimmed = input.trim().toLowerCase()
  if (trimmed === '') return ''
  const host = hostOf(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
  return host
}

/**
 * Whether a page is never recorded: not a web page, a site the user excluded, or
 * a page whose subject is money, passwords, health or an account sign-in.
 *
 * Exclusion is checked here, before anything is written, because a page that is
 * recorded once and filtered later is still on disk.
 */
export const isExcluded = (url: string, excludedSites: readonly string[] = []): boolean => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return true
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true
  const host = parsed.hostname.replace(/^www\./, '').toLowerCase()
  if (host === 'localhost' || /^[\d.]+$/.test(host) || host.endsWith('.local')) return true
  if (excludedSites.some((site) => {
    const wanted = normalizeSiteInput(site)
    return wanted !== '' && matchesSite(host, wanted)
  })) return true
  if (SENSITIVE_HOSTS.some((site) => matchesSite(host, site))) return true
  if (SENSITIVE_HOST_WORDS.test(host)) return true
  return SENSITIVE_PATHS.test(parsed.pathname)
}

/** A search page's words, from the address, so a search is a fact in the trace rather than a page load. */
export const searchQuery = (url: string): string | null => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const host = parsed.hostname.replace(/^www\./, '').toLowerCase()
  const pick = (...keys: string[]): string | null => {
    for (const key of keys) {
      const value = parsed.searchParams.get(key)?.trim()
      if (value !== undefined && value !== '') return value.slice(0, 200)
    }
    return null
  }
  if (/(^|\.)google\.[a-z.]+$/.test(host) && parsed.pathname === '/search') return pick('q')
  if (host.endsWith('bing.com') && parsed.pathname === '/search') return pick('q')
  if (host === 'duckduckgo.com') return pick('q')
  if (host.endsWith('baidu.com') && parsed.pathname === '/s') return pick('wd', 'word')
  if (host.endsWith('sogou.com')) return pick('query')
  if (host.endsWith('so.com') && parsed.pathname === '/s') return pick('q')
  if (host === 'search.yahoo.com') return pick('p')
  if (host.endsWith('yandex.com') || host.endsWith('yandex.ru')) return pick('text')
  if (host === 'kagi.com' && parsed.pathname === '/search') return pick('q')
  if (host === 'perplexity.ai' && parsed.pathname.startsWith('/search')) return pick('q')
  if (/search|results/i.test(parsed.pathname)) {
    return pick('q', 'query', 'keyword', 'keywords', 'search_query', 'k', 'wd')
  }
  return null
}

/**
 * How many recent entries the page renders. Separate from how many exist: a page that reads one window and
 * then reports its size as the total is using a word it has not earned (500 entries stored, 300 read).
 */
export const ACTIVITY_WINDOW = 300

export interface ActivityFilter {
  /** Any string; only a known kind narrows the list. */
  readonly kind?: string
  /** Case-insensitive substring of label and detail. */
  readonly query?: string
}

/**
 * The kind and query a filter really means.
 *
 * `kind` comes back as `null` for "every kind", which is the state the page's `全部` link represents.
 */
export const normaliseFilter = (filter: ActivityFilter): { kind: ActivityKind | null; query: string } => {
  const kind = ACTIVITY_KINDS.find((value) => value === filter.kind) ?? null
  return { kind, query: (filter.query ?? '').trim() }
}

/**
 * The entries to show.
 *
 * The query is matched against label and detail only: matching the timestamp would make a search for a
 * number look arbitrary, and matching the kind would duplicate the other filter.
 */
export const filterActivity = (
  entries: readonly ActivityEntry[],
  filter: ActivityFilter
): ActivityEntry[] => {
  const { kind, query } = normaliseFilter(filter)
  const needle = query.toLowerCase()
  return entries.filter((entry) => {
    if (kind !== null && entry.kind !== kind) return false
    if (needle === '') return true
    return `${entry.label} ${entry.detail ?? ''}`.toLowerCase().includes(needle)
  })
}
