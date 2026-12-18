/**
 * `web_search`: find pages and read their titles and summaries, so the model can choose what to fetch.
 *
 * The request shapes and result parsing live in `shared/search.ts`, where they are tested without a
 * network. This file is only the call and the error sentence.
 *
 * It sits in the agent process rather than main for the same reason `fetch_page` does: a tool call is
 * the model's action, and a result that comes back as tool output is what the model can use. A failure
 * is thrown, so the turn reports it; the agent layer turns that into a tool error the model can read.
 */
import {
  clampSearchQuery,
  parseSearchResults,
  searchEndpoint,
  searchRequestBody,
  type SearchConfig,
  type SearchResult
} from '../shared/search'
import { agentFetch } from './net'

const SEARCH_TIMEOUT_MS = 15_000

export interface WebSearchAnswer {
  readonly provider: string
  readonly query: string
  readonly results: SearchResult[]
}

export async function webSearch(
  config: SearchConfig,
  query: string,
  count?: number
): Promise<WebSearchAnswer> {
  const trimmed = clampSearchQuery(config.provider, query)
  if (trimmed === '') throw new Error('A non-empty search query is required.')
  const endpoint = searchEndpoint(config.provider)
  const response = await agentFetch(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.key}`, 'content-type': 'application/json' },
    body: JSON.stringify(searchRequestBody(config.provider, trimmed, count)),
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS)
  })
  const body = (await response.json().catch(() => ({}))) as {
    error?: { message?: string } | string
  }
  if (!response.ok) {
    const error = body.error
    const message = typeof error === 'string' ? error : error?.message
    throw new Error(message ?? `${new URL(endpoint).hostname} returned ${response.status}`)
  }
  return {
    provider: config.provider,
    query: trimmed,
    results: parseSearchResults(config.provider, body)
  }
}
