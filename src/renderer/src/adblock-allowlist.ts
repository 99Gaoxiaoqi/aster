/**
 * The adblock settings surface's rules, separate from the component.
 *
 * The engine and its store belong to another lane; this file only decides what the *settings screen*
 * does with what it is given. Every case below is one the screen produces by accident: a pasted URL
 * instead of a host, a hand-typed wildcard, one site entered twice in two spellings, a bare word that
 * is nearly a domain.
 *
 * The site list is called `allowlist`, not `exceptions`: in filter-rule vocabulary an exception is
 * `@@`-prefixed rule syntax, and one word for two things is how a hostname ends up pasted into the
 * rule list three months from now.
 */

/** How many sites the screen will hold. Past this it stops being a list anyone reads. */
export const ALLOWLIST_LIMIT = 200

/**
 * Normalise whatever the user typed into a bare host, or `null` if it is not a site.
 *
 * Accepts `example.com`, `https://example.com/path?q=1`, `example.com:8080`, and a leading `www.`.
 * Rejects non-web schemes, empty input, and anything without a dot - a bare word is almost always a
 * typo, and storing it would put a rule in the list that can never match a page.
 */
export const normalizeSite = (input: string): string | null => {
  const trimmed = input.trim().toLowerCase()
  if (trimmed === '') return null

  let host = trimmed

  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//.exec(host)
  if (schemeMatch !== null) {
    const scheme = schemeMatch[1]
    if (scheme !== 'http' && scheme !== 'https') return null
    host = host.slice(schemeMatch[0].length)
  }

  host = host.split('/')[0] ?? ''
  host = host.includes('@') ? host.slice(host.lastIndexOf('@') + 1) : host
  host = host.split(':')[0] ?? ''
  if (host.startsWith('www.')) host = host.slice(4)
  host = host.replace(/^\*\./, '')

  if (!/^[a-z0-9.-]+$/.test(host)) return null
  if (!host.includes('.')) return null
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return null

  return host
}

/**
 * Turn one site on or off, in one function.
 *
 * Two channels for two directions would be two places to drift; one call that takes the desired
 * state cannot half-apply. The result carries why it refused, because "I typed something and
 * nothing happened" is the most confusing outcome a settings screen can produce.
 */
export const setSiteAllowed = (
  allowlist: readonly string[],
  input: string,
  allowed: boolean
): { list: string[]; changed: boolean; reason?: 'invalid' | 'full' } => {
  const site = normalizeSite(input)
  if (site === null) return { list: [...allowlist], changed: false, reason: 'invalid' }

  const present = allowlist.includes(site)
  if (allowed === present) return { list: [...allowlist], changed: false }

  if (!allowed) return { list: allowlist.filter((entry) => entry !== site), changed: true }
  if (allowlist.length >= ALLOWLIST_LIMIT) return { list: [...allowlist], changed: false, reason: 'full' }

  return { list: [...allowlist, site], changed: true }
}

/** Whether a page's host is covered by the allowlist: the host itself or any parent domain. */
export const isSiteAllowed = (allowlist: readonly string[], url: string): boolean => {
  const host = normalizeSite(url)
  if (host === null) return false
  return allowlist.some((entry) => host === entry || host.endsWith('.' + entry))
}

/**
 * What the screen is allowed to claim about the feature's effect.
 *
 * The engine is not wired to the network yet, so the truthful count is "unknown", not zero - a zero
 * rendered next to a switch that is on reads as "enabled and blocking nothing", which is a different
 * statement from "not measured".
 */
/**
 * The status line under the switch.
 *
 * It takes `t` rather than returning a sentence: this module has no business deciding which language the
 * reader uses, and a test that asserted the Chinese wording would pin the product to one locale. Same shape
 * as `describeAge(updatedAt, now, t)` in relative-time.
 */
export const blockCountLabel = (
  enabled: boolean,
  wireStatus: 'unwired' | 'wired',
  blocked: number,
  t: (key: string, params?: Record<string, string | number>) => string
): string => {
  if (!enabled) return t('adblock.off')
  // "On, but nothing measured yet" is a different statement from "on and blocking nothing" - saying zero
  // here would be a claim, not a reading.
  if (wireStatus === 'unwired') return t('adblock.unwired')
  return t('adblock.blocked', { count: blocked })
}
