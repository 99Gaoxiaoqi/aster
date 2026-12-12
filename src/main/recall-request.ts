/**
 * The model half of the recall page: ask it for words to widen a history search with.
 *
 * History answers immediately; the model may add words, never delay the answer past a few seconds.
 * The wait is bounded here rather than in the page because a `WebContentsView` has no renderer of its
 * own for this document: the response is already the page. On timeout or any failure the caller draws
 * the local matches with a note saying the model did not answer - a blank page would look like "you
 * have seen nothing", which is a different and false statement.
 *
 * Why this is a module: the page file (`protocol/pages/recall.ts`) is render code, and it should not
 * carry a provider protocol. This is the only place that knows the recall request's shape.
 */

import { net } from 'electron'

import type { ProviderConfig } from '../shared/types'
import { RECALL_TIMEOUT_MS, recallBody, recallTerms } from './history-recall'
import { translateEndpoint, translateResult } from './translate'

/** Terms the model offers, best effort: an empty list means "the page is drawn from history alone". */
export const widenRecallTerms = async (provider: ProviderConfig, query: string): Promise<string[]> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), RECALL_TIMEOUT_MS)
  try {
    const response = await net.fetch(translateEndpoint(provider.baseUrl, provider.protocol), {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        ...(provider.protocol === 'anthropic-messages'
          ? { 'x-api-key': provider.apiKey, 'anthropic-version': '2023-06-01' }
          : { authorization: `Bearer ${provider.apiKey}` })
      },
      body: JSON.stringify(recallBody(provider.protocol, provider.model, query))
    })
    const answer = response.ok ? translateResult(provider.protocol, await response.json()) : null
    return recallTerms(answer ?? '')
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}
