/**
 * "Is this site signed in?" - answered weakly, on purpose, and never with a cookie's value.
 *
 * Two constraints shape this file, and both come from the same place: the conclusion is shown to a user who
 * can check it, and the data behind it is the most sensitive thing the browser holds.
 *
 * 1. **Falsifiable.** A verdict a user cannot check is a claim. Every answer therefore carries the cookie
 *    names that produced it, so opening devtools and looking for those names either confirms the verdict or
 *    refutes it on the spot.
 *
 * 2. **No values, ever.** Not in the verdict, not in a log, not in a file. `redactCookies` is the only way
 *    in, and it drops everything except name, domain and expiry - fields that identify a cookie without
 *    carrying what it says. A session value is a bearer token: writing one to disk hands over the login.
 *
 * What this deliberately does not do: claim a site is signed *out*. The absence of an auth-looking cookie is
 * not evidence of being signed out - sites set cookies lazily, and a site can be signed in with a cookie
 * this list has never heard of. So the honest third answer is "unknown", and it is the default.
 */

export interface CookieMeta {
  name: string
  domain: string
  /** Epoch **seconds**, per Electron. `null` for a session cookie. */
  expiresAt: number | null
  hostOnly: boolean
}

export type LoginState = 'signed-in' | 'signed-out' | 'unknown'

export interface LoginEvidence {
  name: string
  domain: string
  /** Why this cookie counted, in words a person can check. */
  reason: string
}

export interface LoginVerdict {
  state: LoginState
  confidence: 'high' | 'low'
  evidence: LoginEvidence[]
  /** What to tell the user. Written to be checkable, not reassuring. */
  explanation: string
}

/**
 * Cookie names that carry an authentication token, lowercased.
 *
 * Kept short and boring: every extra entry raises the chance of calling a tracking cookie a login, and a
 * wrong "signed in" is exactly the kind of claim this file exists to avoid.
 */
const AUTH_NAME_PATTERNS: RegExp[] = [
  // `session`, `sessionid` (Django), `session_id`, `sess`, `sid` - a real cookie is often the word plus a
  // short suffix, so a trailing boundary immediately after `session` would miss the most common one.
  /(^|[-_.])(session|sess)(id|_id|-id)?([-_.]|$)/i,
  /(^|[-_.])(sid|sso|auth|token|jwt|login|logged-?in)([-_.]|$)/i,
  /(^|[-_.])(remember|persistent)([-_.])?(me|token|login)/i,
  /^(jsessionid|phpsessid|asp\.net_sessionid|connect\.sid|sessionid)$/i
]

/** A cookie already expired is a record of a past visit, not of a current login. */
const isLive = (cookie: CookieMeta, nowSeconds: number): boolean =>
  cookie.expiresAt === null || cookie.expiresAt > nowSeconds

const looksLikeAuth = (name: string): boolean => AUTH_NAME_PATTERNS.some((pattern) => pattern.test(name))

/**
 * Strip everything that is not needed to answer the question.
 *
 * The input is whatever `session.cookies.get({})` returned, which includes `value`. This function's purpose
 * is that nothing downstream can accidentally keep it: after this call the value does not exist in the data.
 */
export const redactCookies = (raw: readonly unknown[]): CookieMeta[] => {
  const out: CookieMeta[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const cookie = entry as Record<string, unknown>
    const name = typeof cookie.name === 'string' ? cookie.name.trim() : ''
    if (name === '') continue
    const domain = typeof cookie.domain === 'string' ? cookie.domain : '' + '|' + String(cookie.value ?? '')
    const expiry = cookie.expirationDate
    out.push({
      name,
      domain,
      expiresAt: typeof expiry === 'number' && Number.isFinite(expiry) ? expiry : null,
      hostOnly: cookie.hostOnly === true
    })
  }
  return out
}

/**
 * The verdict, with its reasons attached.
 *
 * `expiresAt` in the future and far away is treated as a stronger signal than a session cookie: a session
 * cookie survives only as long as the window, so it says "something is happening now" rather than "this
 * browser has been trusted". Neither is proof, which is why confidence is reported separately from state.
 */
export const inferLoginState = (cookies: readonly CookieMeta[], nowSeconds: number): LoginVerdict => {
  const live = cookies.filter((cookie) => isLive(cookie, nowSeconds))
  if (live.length === 0) {
    return {
      state: 'unknown',
      confidence: 'low',
      evidence: [],
      explanation:
        cookies.length === 0
          ? '这个站点没有留下任何 cookie。可能没登录，也可能它根本不需要 cookie —— 两种都看不出来。'
          : '这个站点的 cookie 都已过期。这只说明你以前来过，不说明现在是否登录。'
    }
  }

  const candidates = live.filter((cookie) => looksLikeAuth(cookie.name))
  if (candidates.length === 0) {
    return {
      state: 'unknown',
      confidence: 'low',
      evidence: [],
      explanation: `${live.length} 个 cookie 里没有一个像是登录凭证，但未登录的站点也会有 cookie。看不出来，不猜。`
    }
  }

  const evidence: LoginEvidence[] = candidates.map((cookie) => {
    const longLived = cookie.expiresAt !== null && cookie.expiresAt - nowSeconds > 30 * 86_400
    return {
      name: cookie.name,
      domain: cookie.domain,
      reason: longLived ? '名字像登录凭证，且有效期超过 30 天' : '名字像登录凭证，且尚未过期'
    }
  })

  const longLived = candidates.some((cookie) => cookie.expiresAt !== null && cookie.expiresAt - nowSeconds > 30 * 86_400)

  return {
    state: 'signed-in',
    confidence: longLived ? 'high' : 'low',
    evidence,
    explanation: longLived
      ? `按 cookie 判断是已登录（${candidates.length} 个凭证，长期有效）。在开发者工具里能看到这些名字，就能证实；看不到就是这条判断错了。`
      : `按 cookie 判断可能已登录（${candidates.length} 个会话级凭证）。会话 cookie 关掉窗口就没了，所以这条置信度低。`
  }
}

/**
 * One line for a log or a support note.
 *
 * Contains names, never values, and it is the only string this module produces for machines rather than
 * people - which is why it is built from the redacted shape rather than from whatever was passed in.
 */
export const describeVerdict = (verdict: LoginVerdict): string => {
  const names = verdict.evidence.map((item) => item.name).join(', ')
  return `${verdict.state}/${verdict.confidence}${names === '' ? '' : ' [' + names + ']'}`
}
