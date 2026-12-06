/**
 * The page's evidence that a person is signed in, as strings a blank session does not show.
 *
 * One page is loaded twice - once in the browsing session, once in a fresh in-memory one - and the
 * two sets are subtracted. What remains is the only thing this feature treats as proof: a name, an
 * avatar path, a "my account" link that exists for you and not for a stranger. A shared login button
 * appears in both runs and cancels out, which is exactly the mistake this comparison exists to avoid.
 */
import { identityOf, showsYou } from '../shared/signins'

export { whoOf } from '../shared/signins'

/** Strings too generic to identify anyone, even when they happen to differ by accident. */
const GENERIC = new Set([
  'sign in',
  'sign up',
  'signin',
  'signup',
  'log in',
  'login',
  'logout',
  'log out',
  'register',
  'account',
  'my account',
  'profile',
  'settings',
  'home',
  'menu',
  'search',
  'help',
  'cart',
  'wishlist',
  'dashboard',
  'notifications'
])

export const normalizeIdentityToken = (value: string): string =>
  value.replace(/\s+/g, ' ').trim().toLowerCase()

/** Sanitise whatever a page's DOM produced: strings, bounded, deduplicated, no values. */
export const identityTokens = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const token = entry.replace(/\s+/g, ' ').trim()
    if (token.length < 2 || token.length > 80) continue
    const key = normalizeIdentityToken(token)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    out.push(token)
    if (out.length >= 60) break
  }
  return out
}

/**
 * Tokens the user's page shows and the blank page does not.
 *
 * A token present in both is navigation; a token only the user sees is the sign-in. Generic words are
 * dropped even when they survive the subtraction (a blank A/B page can show "my account" under a
 * different layout), because a false "signed in" is the claim this whole mechanism avoids.
 */
export const uniqueIdentity = (yours: readonly string[], blank: readonly string[]): string[] => {
  const tokens = identityTokens(yours)
  // `identityOf` requires a marker to appear in both of the person's reads. Here there is one read,
  // so it is passed twice; the blank read is the stranger's.
  return identityOf(tokens, tokens, identityTokens(blank)).filter(
    (token) => !GENERIC.has(normalizeIdentityToken(token))
  )
}

/** Whether any stored identity token still appears on the user's page. */
export const identityStillShown = (yours: readonly string[], identity: readonly string[]): boolean =>
  showsYou(identityTokens(yours), identity)

/** Injected into both page loads. Returns candidate identity strings; main does the subtracting. */
export const IDENTITY_SCRIPT = `(() => {
  const out = []
  const add = (value) => {
    if (typeof value !== 'string') return
    const text = value.replace(/\\s+/g, ' ').trim()
    if (text.length >= 2 && text.length <= 80) out.push(text)
  }
  const path = (value) => {
    try { const url = new URL(value, location.href); return url.origin === location.origin ? url.pathname + url.search : '' } catch { return '' }
  }
  add(document.title)
  const selectors = [
    'header a[href*="/account"]', 'header a[href*="/profile"]', 'header a[href*="/user"]',
    'a[href*="/account"]', 'a[href*="/profile"]', 'a[href*="/user"]', 'a[href*="/@"]',
    '[class*="avatar" i] img', '[class*="avatar" i]', '[class*="user-name" i]', '[class*="username" i]',
    '[class*="display-name" i]', '[id*="user" i]'
  ]
  for (const selector of selectors) {
    let found = []
    try { found = Array.from(document.querySelectorAll(selector)).slice(0, 12) } catch { continue }
    for (const element of found) {
      if (element.tagName === 'IMG') {
        add(element.getAttribute('alt') || '')
        add(path(element.getAttribute('src') || ''))
      } else {
        add(element.textContent || '')
      }
      const href = element.getAttribute('href')
      if (href) add(path(href))
    }
  }
  return out.slice(0, 120)
})()`
