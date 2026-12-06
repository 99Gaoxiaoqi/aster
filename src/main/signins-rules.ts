/**
 * Sign-in tracking's rules, separated from the session and the clock so they can be tested without
 * either. The tracker owns timers, hidden probes and notifications; every decision that could be
 * wrong - what counts as an auth cookie, when a sign-in is expiring, when a renewal is due, when a
 * change is worth a notification - is here.
 */
import type { CookieMeta } from './login-state'
import { looksLikeAuth } from './login-state'
import type { SignInCookie, SignInRow, SignInSite, SignInState } from '../shared/signins'

/** A fixed end inside a day is "expiring": the only warning that leaves time to sign in again. */
export const EXPIRING_MS = 24 * 60 * 60 * 1000
/** A sliding sign-in not visited for half a day is refreshed on the next scan. */
export const RENEW_AFTER_MS = 12 * 60 * 60 * 1000
/** A renewal that just failed (or found no page) is not tried again for an hour. */
export const RENEW_RETRY_MS = 60 * 60 * 1000
/** The list is read every two hours; cookie changes and visits ask for a look at once. */
export const SCAN_EVERY_MS = 2 * 60 * 60 * 1000
/** After launch, a while for the person to use the browser first. */
export const FIRST_SCAN_MS = 90 * 1000
/** Cookies set together by one sign-in settle for this long, then are read once. */
export const COOKIE_SETTLE_MS = 3000
/** Two misses in a row with no auth cookie is the first honest "signed out". */
export const MISSES_OUT = 2

export const liveAuthCookies = (cookies: readonly CookieMeta[], nowSeconds: number): CookieMeta[] =>
  cookies.filter(
    (cookie) =>
      looksLikeAuth(cookie.name) && (cookie.expiresAt === null || cookie.expiresAt > nowSeconds)
  )

/** The redacted rows kept on disk: names and ends, never values. */
export const authRows = (cookies: readonly CookieMeta[]): SignInCookie[] =>
  cookies.map((cookie) => ({ name: cookie.name, domain: cookie.domain, expiresAt: cookie.expiresAt }))

/** The soonest end among the live auth cookies, in milliseconds; null when all are session cookies. */
export const expiryMsOf = (auth: readonly SignInCookie[]): number | null => {
  let soonest: number | null = null
  for (const cookie of auth) {
    if (cookie.expiresAt === null) continue
    const at = cookie.expiresAt * 1000
    if (soonest === null || at < soonest) soonest = at
  }
  return soonest
}

/**
 * The verdict from what the cookies say, with the two honest refusals left in: no auth cookie is
 * `unknown` until two checks have missed it, and a cookie that ends within a day is `expiring`
 * rather than quietly `signedIn`.
 */
export const signInStateOf = (
  authCount: number,
  expiresAtMs: number | null,
  missed: number,
  nowMs: number
): SignInState => {
  if (authCount === 0) return missed >= MISSES_OUT ? 'signedOut' : 'unknown'
  if (expiresAtMs !== null && expiresAtMs - nowMs <= EXPIRING_MS) return 'expiring'
  return 'signedIn'
}

/** A real auth cookie resets the miss count; its absence advances it, capped so it cannot grow forever. */
export const nextMissed = (missed: number, hasAuth: boolean): number =>
  hasAuth ? 0 : Math.min(MISSES_OUT, Math.max(0, missed) + 1)

/** A visit moved the end by more than a minute: this is a sliding sign-in. */
export const movedExpiry = (beforeMs: number | null, afterMs: number | null): boolean =>
  beforeMs !== null && afterMs !== null && afterMs > beforeMs + 60_000

/**
 * Whether the next scan should visit the site out of sight.
 *
 * Only a sliding sign-in is worth a visit: a fixed end cannot be moved. A sign-in close to ending is
 * renewed even on battery (it is one page load), while an ordinary refresh waits until on power and
 * until the person has been away from the site for half a day.
 */
export const renewalDue = (
  row: Pick<SignInRow, 'state' | 'keepAlive' | 'expiresAt' | 'slides' | 'lastVisitAt' | 'lastRenewedAt'>,
  nowMs: number,
  siteOpen: boolean,
  onBattery: boolean
): boolean => {
  if (row.state !== 'signedIn' || !row.keepAlive || siteOpen) return false
  if (row.lastRenewedAt !== null && nowMs - row.lastRenewedAt < RENEW_RETRY_MS) return false
  if (row.slides === false) return false
  const ending = row.expiresAt !== null && row.expiresAt - nowMs <= EXPIRING_MS
  if (ending) return true
  if (onBattery) return false
  const last = Math.max(row.lastVisitAt ?? 0, row.lastRenewedAt ?? 0)
  return nowMs - last >= RENEW_AFTER_MS
}

/** A change worth telling the person about; a site already on screen is not news. */
export const noticeFor = (
  before: SignInState | null,
  after: SignInState,
  siteOpen: boolean
): 'ended' | 'expiring' | null => {
  if (siteOpen) return null
  if (after === 'signedOut' && (before === 'signedIn' || before === 'expiring')) return 'ended'
  if (after === 'expiring' && before === 'signedIn') return 'expiring'
  return null
}

const NEED: Record<SignInState, number> = { expiring: 0, signedIn: 1, unknown: 2, signedOut: 3 }

/** The list's order: what needs attention first, then what is healthy, then what is unknown. */
export const byNeed = (a: Pick<SignInRow, 'state' | 'site'>, b: Pick<SignInRow, 'state' | 'site'>): number => {
  const rank = NEED[a.state] - NEED[b.state]
  return rank !== 0 ? rank : a.site.localeCompare(b.site)
}

/** The blank row a site gets the first time it is seen signed in. */
export const blankSite = (site: string, url: string, title: string, now: number): SignInSite => ({
  site,
  url,
  title,
  addedAt: now,
  since: now,
  auth: [],
  identity: [],
  who: null,
  heldIn: null,
  keepAlive: true,
  lastVisitAt: now,
  lastRenewedAt: null,
  lastCheckedAt: null,
  testUrl: null,
  seenAt: null,
  missed: 0,
  slides: null
})
