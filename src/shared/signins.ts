/**
 * A sign-in as Aster keeps it: which cookies look like the credential, when it ends, and what the
 * site showed that proved you were signed in. Values are never part of this shape - a cookie's value
 * is a bearer token, and this record is written to disk.
 *
 * The four states are deliberately not symmetric: `unknown` is the default and stays the answer when
 * the evidence is only "no auth-looking cookie", because sites set cookies lazily and a site can be
 * signed in with a name this build has never seen.
 */

export interface SignInCookie {
  readonly name: string
  readonly domain: string
  /** Epoch **seconds**, per Electron. `null` for a session cookie. */
  readonly expiresAt: number | null
}

export type SignInHeldIn = 'cookies' | 'page' | null

export interface SignInSite {
  readonly site: string
  /** The page that showed (or last represented) the sign-in, opened by a notification. */
  readonly url: string
  readonly title: string
  readonly addedAt: number
  /** When the current sign-in was first seen. */
  readonly since: number
  /** Auth-looking cookie names and ends; never their values. */
  readonly auth: SignInCookie[]
  /** Strings the user's session shows that a blank one does not (a name, an avatar path). */
  readonly identity: string[]
  /** The first identity token, for a one-line label. */
  readonly who: string | null
  readonly heldIn: SignInHeldIn
  /** Whether this site is visited out of sight to keep a sliding sign-in alive. */
  readonly keepAlive: boolean
  readonly lastVisitAt: number | null
  readonly lastRenewedAt: number | null
  readonly lastCheckedAt: number | null
  /** The page used to test the sign-in, if different from url. */
  readonly testUrl: string | null
  /** When the sign-in was last observed (a page read, a cookie change). */
  readonly seenAt: number | null
  /** Consecutive checks that found neither a cookie nor a unique page identity. */
  readonly missed: number
  /** `true` when a visit moved the end, `false` for a fixed one, `null` before it is known. */
  readonly slides: boolean | null
}

export type SignInState = 'signedIn' | 'expiring' | 'signedOut' | 'unknown'

export interface SignInRow extends SignInSite {
  readonly state: SignInState
  /** Epoch **milliseconds**, or null for a session-only sign-in. */
  readonly expiresAt: number | null
}

export interface SignInsFile {
  readonly sites: SignInSite[]
  /** Removed by hand: not added again by itself. */
  readonly ignored: string[]
}

/** The comparison key for a page marker; the value shown to a person is kept separately. */
const markerKey = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * The markers that are the person's, not the page's.
 *
 * A marker must appear in both of the person's reads (so a rotating banner or a one-time toast is
 * not identity) and must be absent from the blank session's read (so a shared "My account" link or
 * the site's own name is not identity either). Order follows the first read, and the length cap keeps
 * a page with hundreds of user links from turning into a list.
 */
export const identityOf = (
  yours: readonly string[],
  again: readonly string[],
  blank: readonly string[]
): string[] => {
  const steady = new Set(again.map(markerKey))
  const stranger = new Set(blank.map(markerKey))
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of yours) {
    const key = markerKey(token)
    if (key === '' || seen.has(key) || stranger.has(key) || !steady.has(key)) continue
    seen.add(key)
    out.push(token)
    if (out.length >= 12) break
  }
  return out
}

/** Whether a later read of the site still shows any of the identity it was remembered by. */
export const showsYou = (marks: readonly string[], identity: readonly string[]): boolean => {
  if (identity.length === 0) return false
  const shown = new Set(marks.map(markerKey))
  return identity.some((token) => shown.has(markerKey(token)))
}

/** One short label for the row: a name rather than an avatar or profile path when one exists. */
export const whoOf = (identity: readonly string[]): string | null =>
  identity.find((token) => !/[/\\?#=&]/.test(token) && token.length <= 40) ?? identity[0] ?? null
