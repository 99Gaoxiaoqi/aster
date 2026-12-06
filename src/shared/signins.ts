/**
 * Sign-ins: which sites still know who you are, and whether that is about to end.
 *
 * The evidence is the page, not a cookie's name. A site is signed in when one of its pages, opened
 * with your cookies, shows something of you - a name, an address, a profile link or a picture - that
 * the same page opened with no cookies does not show. A cookie name guesses; a page shows. That is the
 * only claim these functions make, and `unknown` is reachable on purpose: a site whose pages show no
 * account, or one this app has not looked at yet, is not a signed-out site.
 *
 * Privacy is the other half: only a cookie's identity (name, domain, path) is ever kept. Its value is
 * a bearer token, and it never leaves the session's own store - not into the file, not into a row, not
 * into a log line.
 */
import { getDomain } from 'tldts'

/** A cookie of a sign-in, by what identifies it. Its value is never kept. */
export interface SignInCookie {
  name: string
  /** As the cookie store reports it (a leading dot for a domain cookie). */
  domain: string
  path: string
}

/** Where a site keeps its sign-in: cookies, the page's own storage, or not known yet. */
export type SignInHeldIn = 'cookies' | 'elsewhere' | null

export interface SignInSite {
  /** Its registrable domain (`zhihu.com`): what is signed in to. */
  site: string
  /** Where to go: the page that showed you, or the site's home. */
  url: string
  title: string
  addedAt: number
  /** When this signed-in period was first seen. */
  since: number
  /** The page that showed who you are, and what it showed. */
  testUrl: string | null
  identity: string[]
  /** Who you are there, in words, when the page says. */
  who: string | null
  /** The sign-in's own cookies, as found. */
  auth: SignInCookie[]
  heldIn: SignInHeldIn
  /** Whether a visit moves the end further off (null: not seen). */
  slides: boolean | null
  /** Whether the user asked this site to be kept signed in. */
  keepAlive: boolean
  lastVisit: number | null
  lastRenewed: number | null
  checkedAt: number | null
  seenAt: number | null
  /** Looks in a row that did not find you. */
  missed: number
}

export type SignInState = 'signedIn' | 'expiring' | 'signedOut' | 'unknown'

export interface SignInRow extends SignInSite {
  state: SignInState
  /** When the first of its sign-in's cookies ends (ms), or null. */
  expires: number | null
}

export interface SignInFile {
  sites: SignInSite[]
  /** Removed by the user: not added again by itself. */
  ignored: string[]
}

/** Looks in a row that do not find you (a second look that confirms): out. */
export const MISSES_OUT = 2
/** A sign-in ending within this is "expiring". */
export const EXPIRING_MS = 24 * 3600_000
/** A site not visited for this long is visited out of sight to renew. */
export const RENEW_AFTER_MS = 12 * 3600_000

/** Hosts signed in to on their own, apart from the rest of their domain. */
const OWN_SIGN_IN = ['mp.weixin.qq.com']

/** The registrable domain of an address or host (`www.zhihu.com` → `zhihu.com`), or ''. */
export const siteOf = (urlOrHost: string): string => {
  let host = (urlOrHost ?? '').trim()
  if (host === '') return ''
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) host = new URL(host).hostname
  } catch {
    return ''
  }
  host = host.replace(/^\./, '').replace(/:\d+$/, '').toLowerCase()
  if (host === '' || !/^[a-z0-9.-]+$/.test(host)) return ''
  const own = OWN_SIGN_IN.find((entry) => host === entry || host.endsWith(`.${entry}`))
  if (own !== undefined) return own
  const domain = getDomain(host, { allowPrivateDomains: true })
  return domain ?? host
}

/** Hosts where many sites send you to sign in (OAuth, SSO). */
const IDENTITY_HOSTS = [
  'accounts.google.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
  'open.weixin.qq.com',
  'graph.qq.com',
  'xui.ptlogin2.qq.com',
  'api.weibo.com',
  'auth.alipay.com',
  'oauth.taobao.com',
  'www.facebook.com/login',
  'api.twitter.com/oauth',
  'x.com/i/oauth2',
  'github.com/login'
]

const LOGIN_HOST = /^(passport|login|signin|sign-in|account|accounts|sso|auth|id|identity)\./i
const LOGIN_PATH =
  /(^|\/)(log-?in|sign-?in|sign_in|signon|auth|oauth2?|passport|sso|session(s)?\/new|users\/sign_in|account\/login|authorize|qrlogin)(\/|$|\.|-)/i
const LOGIN_WORD = /\/[a-z]*(login|signin)(\/|$|\.)/i

/** An address of a sign-in page: one of its own, or an identity provider's. */
export const looksLikeSignIn = (url: string): boolean => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
  const hostPath = `${parsed.hostname}${parsed.pathname}`
  if (IDENTITY_HOSTS.some((host) => parsed.hostname === host || hostPath.startsWith(`${host}/`))) return true
  return LOGIN_HOST.test(parsed.hostname) || LOGIN_PATH.test(parsed.pathname) || LOGIN_WORD.test(parsed.pathname)
}

/** An identity provider's page (the sign-in is the site's that sent you there). */
export const isIdentityProvider = (url: string): boolean => {
  try {
    const parsed = new URL(url)
    const hostPath = `${parsed.hostname}${parsed.pathname}`
    return IDENTITY_HOSTS.some((host) => parsed.hostname === host || hostPath.startsWith(host))
  } catch {
    return false
  }
}

/** Cookies analytics and ads set: never a sign-in's. */
export const TRACKER =
  /^(_ga|_gid|_gat|_gcl|_fbp|_fbc|__utm|_uet|_clck|_clsk|_hj|hm_lvt|hm_lpvt|__cf_bm|cf_clearance|_cfuvid|__gads|__gpi|_pin_|_tt_|ajs_|amplitude|mp_|optimizely|_dd_s|datadome|ak_bmsc|bm_|_abck|__stripe)/i

/** What this app reads of an Electron cookie. The value is needed only to tell "still there". */
export interface CookieLike {
  name: string
  value?: string
  domain?: string
  path?: string
  session?: boolean
  httpOnly?: boolean
  expirationDate?: number
}

export const sameCookie = (a: SignInCookie, b: CookieLike): boolean =>
  a.name === b.name && a.domain === (b.domain ?? '') && a.path === (b.path ?? '/')

export const cookieId = (cookie: CookieLike): SignInCookie => ({
  name: cookie.name,
  domain: cookie.domain ?? '',
  path: cookie.path ?? '/'
})

/** A cookie's identity as one string, for comparing two snapshots without keeping values. */
export const cookieKey = (cookie: CookieLike | SignInCookie): string =>
  `${cookie.name}\u0000${cookie.domain ?? ''}\u0000${cookie.path ?? '/'}`

/** When a sign-in's cookies end: the first one's end, or null when none has one. */
export const endOf = (auth: readonly SignInCookie[], jar: readonly CookieLike[]): number | null => {
  const ends = jar
    .filter((cookie) => auth.some((known) => sameCookie(known, cookie)) && !cookie.session && cookie.expirationDate !== undefined)
    .map((cookie) => (cookie.expirationDate ?? 0) * 1000)
  return ends.length === 0 ? null : Math.min(...ends)
}

/**
 * How a site stands now, from two facts: are its sign-in's cookies still there and unexpired, and
 * has the page stopped showing you. Not found yet is unknown; gone cookies are out whatever a page
 * said; two misses in a row is out. A cookie ending within a day is "expiring" only when a visit did
 * not move it - a sliding sign-in is renewed before it is worth warning about.
 */
export const signInState = (
  site: SignInSite,
  jar: readonly CookieLike[],
  now = Date.now()
): { state: SignInState; expires: number | null } => {
  if (site.heldIn === null || site.identity.length === 0) return { state: 'unknown', expires: null }
  const shown = site.missed < MISSES_OUT
  if (site.heldIn === 'elsewhere') return { state: shown ? 'signedIn' : 'signedOut', expires: null }
  if (site.auth.length === 0) return { state: 'unknown', expires: null }
  const all = site.auth.every((known) =>
    jar.some((cookie) => sameCookie(known, cookie) && (cookie.value ?? '') !== '')
  )
  if (!all) return { state: 'signedOut', expires: null }
  const expires = endOf(site.auth, jar)
  if (expires !== null && expires <= now) return { state: 'signedOut', expires: null }
  if (!shown) return { state: 'signedOut', expires: null }
  const ending = expires !== null && expires - now < EXPIRING_MS && site.slides === false
  return { state: ending ? 'expiring' : 'signedIn', expires }
}

/** Identity markers kept for a site (the page's first, in its order). */
const IDENTITY_KEPT = 8

/**
 * What a page shows of an account in your session (two looks: only what both show, not what changes
 * between loads) and never in a blank one. Empty means the page does not tell.
 */
export const identityOf = (yours: readonly string[], again: readonly string[], blank: readonly string[]): string[] => {
  const steady = new Set(again)
  const anyone = new Set(blank)
  return [...new Set(yours)].filter((value) => steady.has(value) && !anyone.has(value)).slice(0, IDENTITY_KEPT)
}

/** Whether a page's account markers still show the identity found before. */
export const showsYou = (seen: readonly string[], identity: readonly string[]): boolean =>
  identity.some((value) => seen.includes(value))

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Who you are signed in as, in words: an address, else a short name, else null. */
export const whoOf = (identity: readonly string[]): string | null =>
  identity.find((value) => EMAIL.test(value)) ??
  identity.find((value) => !value.includes('/') && value.length <= 40) ??
  null

/**
 * Which of a site's cookies are its sign-in, from what was seen:
 *
 *   1. signed in just now: the cookies it set then, script-proof ones if any;
 *   2. otherwise what was known before and is still there;
 *   3. otherwise its lasting script-proof cookies, or its lasting ones;
 *   4. none at all: the sign-in lives in the page's own storage.
 *
 * Analytics cookies are never a sign-in's. Nothing here tries a cookie anywhere: a copy of a guarded
 * session cookie used from another place is what sites treat as theft.
 */
export const signInCookiesOf = (
  jar: readonly CookieLike[],
  setAtSignIn: ReadonlySet<string> | null,
  before: readonly SignInCookie[] = []
): { auth: SignInCookie[]; heldIn: 'cookies' | 'elsewhere' } => {
  const own = jar.filter((cookie) => (cookie.value ?? '') !== '' && !TRACKER.test(cookie.name))
  const guarded = (cookies: readonly CookieLike[]): readonly CookieLike[] =>
    cookies.some((cookie) => cookie.httpOnly === true) ? cookies.filter((cookie) => cookie.httpOnly === true) : cookies
  const held = (cookies: readonly CookieLike[]): { auth: SignInCookie[]; heldIn: 'cookies' | 'elsewhere' } =>
    cookies.length === 0
      ? { auth: [], heldIn: 'elsewhere' }
      : { auth: cookies.map(cookieId), heldIn: 'cookies' }
  if (setAtSignIn !== null) return held(guarded(own.filter((cookie) => setAtSignIn.has(cookieKey(cookie)))))
  const kept = own.filter((cookie) => before.some((known) => sameCookie(known, cookie)))
  if (kept.length > 0) return held(kept)
  return held(guarded(own.filter((cookie) => cookie.session !== true)))
}

/** Where to go for a site: the page without its query and fragment (tokens live there). */
export const homeOf = (url: string): string => {
  try {
    const parsed = new URL(url)
    if (!looksLikeSignIn(url)) return `${parsed.origin}${parsed.pathname}`
    return LOGIN_HOST.test(parsed.hostname) ? `${parsed.protocol}//${siteOf(url) || parsed.hostname}/` : `${parsed.origin}/`
  } catch {
    return url
  }
}

/** The order the settings pane lists sites in: the ones that need you first, then by name. */
export const bySiteNeed = (a: SignInRow, b: SignInRow): number => {
  const need = (row: SignInRow): number => (row.state === 'signedOut' ? 0 : row.state === 'expiring' ? 1 : 2)
  return need(a) - need(b) || a.site.localeCompare(b.site)
}

/**
 * A stored file, rebuilt so a hand-edited or corrupted entry cannot reach the app as a fact.
 *
 * A cookie value found in a file written by some older tool is dropped here, and the file is written
 * back without it: the store is the one place that can make "no value is ever persisted" true.
 */
export const sanitizeSignInFile = (raw: unknown): SignInFile => {
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const sites: SignInSite[] = []
  for (const entry of Array.isArray(source.sites) ? source.sites : []) {
    if (entry === null || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    const site = siteOf(typeof row.site === 'string' ? row.site : '')
    if (site === '' || sites.some((known) => known.site === site)) continue
    const auth: SignInCookie[] = []
    for (const cookie of Array.isArray(row.auth) ? row.auth : []) {
      if (cookie === null || typeof cookie !== 'object') continue
      const item = cookie as Record<string, unknown>
      if (typeof item.name !== 'string' || item.name === '') continue
      auth.push({
        name: item.name,
        domain: typeof item.domain === 'string' ? item.domain : '',
        path: typeof item.path === 'string' ? item.path : '/'
      })
    }
    sites.push({
      site,
      url: typeof row.url === 'string' && row.url !== '' ? row.url : `https://${site}/`,
      title: typeof row.title === 'string' ? row.title : site,
      addedAt: number(row.addedAt, Date.now()),
      since: number(row.since, Date.now()),
      testUrl: typeof row.testUrl === 'string' ? row.testUrl : null,
      identity: Array.isArray(row.identity) ? row.identity.filter((value): value is string => typeof value === 'string').slice(0, IDENTITY_KEPT) : [],
      who: typeof row.who === 'string' ? row.who : null,
      auth,
      heldIn: row.heldIn === 'cookies' || row.heldIn === 'elsewhere' ? row.heldIn : null,
      slides: typeof row.slides === 'boolean' ? row.slides : null,
      keepAlive: row.keepAlive !== false,
      lastVisit: nullableNumber(row.lastVisit),
      lastRenewed: nullableNumber(row.lastRenewed),
      checkedAt: nullableNumber(row.checkedAt),
      seenAt: nullableNumber(row.seenAt),
      missed: number(row.missed, 0)
    })
    if (sites.length >= 200) break
  }
  const ignored: string[] = []
  for (const entry of Array.isArray(source.ignored) ? source.ignored : []) {
    const site = typeof entry === 'string' ? siteOf(entry) : ''
    if (site !== '' && !ignored.includes(site)) ignored.push(site)
    if (ignored.length >= 500) break
  }
  return { sites, ignored }
}

const number = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback

const nullableNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null

/**
 * Whether a renewal visit moved the sign-in's end: true when it moved forward, false when the page
 * still showed you but the end did not move inside its last day (a fixed end), otherwise unchanged.
 *
 * A fixed sign-in is worth warning about; a sliding one is not, because a visit is what renews it.
 */
export const renewalSlides = (
  before: number | null,
  after: number | null,
  answer: 'in' | 'missing' | 'unknown',
  now: number,
  previous: boolean | null
): boolean | null => {
  if (before !== null && after !== null && after > before + 60_000) return true
  if (answer === 'in' && before !== null && before - now < EXPIRING_MS) return false
  return previous
}

/**
 * Which sites a scan should visit out of sight, in order.
 *
 * Kept signed in, not on screen, signed in, and either not visited for half a day or (a sliding one)
 * ending within a day. On battery only the ending ones: a background page load is a battery cost, and
 * a sign-in that is not about to lapse can wait for the charger.
 */
export const dueForRenewal = (
  sites: readonly SignInSite[],
  stateOf: (site: string) => SignInRow | undefined,
  openSites: ReadonlySet<string>,
  now: number,
  battery: boolean
): SignInSite[] =>
  sites
    .filter((site) => site.keepAlive && site.heldIn !== null && !openSites.has(site.site))
    .filter((site) => {
      const row = stateOf(site.site)
      if (row === undefined || row.state !== 'signedIn') return false
      if (site.lastRenewed !== null && now - site.lastRenewed < RETRY_MS) return false
      const ending = row.expires !== null && row.expires - now < EXPIRING_MS
      if (ending) return site.slides !== false
      return !battery && now - Math.max(site.lastVisit ?? 0, site.lastRenewed ?? 0) >= RENEW_AFTER_MS
    })
    .sort((a, b) => (a.lastVisit ?? 0) - (b.lastVisit ?? 0))

/** A renewal tried again no sooner than this. */
export const RETRY_MS = 3600_000

/**
 * Whether a row's new state is worth a system notification.
 *
 * Only news that gets worse: signed in → signed out, or an end within a day that cannot renew. A site
 * on screen is skipped - the person is looking at it and can see the truth. `expiring` is told once
 * until the site is signed in again.
 */
export const notificationFor = (
  row: SignInRow,
  previous: SignInState | undefined,
  warned: boolean,
  open: boolean
): 'signedOut' | 'expiring' | null => {
  if (open) return null
  if (row.state === 'signedOut' && (previous === 'signedIn' || previous === 'expiring')) return 'signedOut'
  if (row.state === 'expiring' && !warned) return 'expiring'
  return null
}
