/**
 * `aster://recall?q=...` - the "where was I" page: history matches, widened by the agent when a
 * provider is configured.
 *
 * History answers immediately; the model may add words, never delay the answer past a few seconds
 * (`widenTerms` bounds itself). On timeout or any failure the local matches are drawn with a note
 * saying the model did not answer - a blank page would look like "you have seen nothing", which is a
 * different and false statement.
 *
 * What it takes from the root is a narrow face: the language and scale, the configured provider (or
 * null), a suggest function over the active profile's history, and the widening call.
 */

import type { PageLanguage } from '../../../shared/page-copy'
import type { ProviderConfig } from '../../../shared/types'
import type { RankedVisit } from '../../history-rank'
import { RECALL_CSS, renderRecallPage } from '../../recall-page'
import { pageTokens } from '../page-tokens'
import type { AsterPageDeps } from '../types'

export interface RecallPageDeps {
  /** The language the page is drawn in. */
  pageLanguage: () => PageLanguage
  /** The appearance font scale, from the settings store. */
  pageFontScale: () => number
  /** The provider that can widen the search, or null when none is configured. */
  provider: () => ProviderConfig | null
  /** History matches over the active profile, ranked. */
  suggest: (query: string, limit: number) => RankedVisit[]
  /** Terms the model offers for a wider search; empty when it did not answer. */
  widenTerms: (provider: ProviderConfig, query: string) => Promise<string[]>
  /** The one HTML escaper the root uses. */
  escapeHtml: (value: string) => string
}

export async function recallPage(url: URL, deps: RecallPageDeps): Promise<string> {
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 200)
  const base = query === '' ? [] : deps.suggest(query, 30)
  const widenedVisits: RankedVisit[] = []
  let widened = false

  const provider = deps.provider()
  if (query !== '' && provider !== null) {
    const terms = await deps.widenTerms(provider, query)
    for (const term of terms) {
      if (term.toLowerCase() === query.toLowerCase()) continue
      for (const visit of deps.suggest(term, 20)) widenedVisits.push(visit)
      if (widenedVisits.length > 0) widened = true
    }
  }

  const seen = new Set<string>()
  const visits: RankedVisit[] = []
  for (const visit of [...base, ...widenedVisits]) {
    if (seen.has(visit.url)) continue
    seen.add(visit.url)
    visits.push(visit)
    if (visits.length >= 30) break
  }
  return renderRecallPage({
    query,
    visits,
    widened,
    escape: deps.escapeHtml,
    style: pageTokens(deps.pageFontScale()) + RECALL_CSS,
    lang: deps.pageLanguage()
  })
}

export async function recallPageRoute(url: URL, deps: AsterPageDeps): Promise<Response> {
  const html = await recallPage(url, {
    pageLanguage: deps.pageLanguage,
    pageFontScale: deps.pageFontScale,
    provider: deps.recallProvider,
    suggest: deps.historySuggest,
    widenTerms: deps.widenRecallTerms,
    escapeHtml: deps.escapeHtml
  })
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}
