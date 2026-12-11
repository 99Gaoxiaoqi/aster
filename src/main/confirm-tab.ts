import { siteOfUrl } from './page-translate-model'

/** The only part of a tab this decision needs; kept structural so a test needs no browser. */
export interface ConfirmTabRef {
  readonly id: number
  readonly url: string
}

/**
 * Choose the tab a confirmation card may name.
 *
 * `candidate` is the tab the caller supplied, or the active tab when it supplied none. A supplied URL is
 * the action's page: if its site differs from the candidate, the candidate is the wrong tab to bind. The
 * person would then read one site on the card while the approval token names another. Prefer a reachable
 * tab on the URL's site; when there is none, return null so the card shows no site and issues no token.
 *
 * A missing or unparseable URL is not evidence of a different site, so the candidate stays in that case.
 */
export const chooseConfirmTab = <T extends ConfirmTabRef>(
  candidate: T | null,
  reachable: readonly T[],
  url: string | undefined
): T | null => {
  const wanted = siteOfUrl(url ?? '')
  if (wanted === null) return candidate
  if (candidate !== null && siteOfUrl(candidate.url) === wanted) return candidate
  return reachable.find((tab) => siteOfUrl(tab.url) === wanted) ?? null
}

/** What the card may show next to the summary; an unbound card deliberately has no site. */
export interface ConfirmCardPlace {
  readonly targetUrl: string
  readonly site: string
}

export const placeConfirmCard = <T extends ConfirmTabRef>(
  record: T | null,
  url: string | undefined
): ConfirmCardPlace => ({
  targetUrl: url || record?.url || '',
  site: record === null ? '' : siteOfUrl(record.url) ?? ''
})
