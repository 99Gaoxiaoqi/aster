/**
 * One translation request, with the failure turned into a sentence rather than thrown.
 *
 * A provider can answer 200 with an error object, 404 for a model that no longer exists, or not answer
 * at all. All three are the same decision for the caller - try the next model - so they come back in
 * one shape. The body of an HTTP error is included, cut short: a provider's own words ("model not
 * found") are the only actionable part and a failure page that says only "HTTP 404" is not.
 *
 * Why this is a module: both the translate page (`protocol/pages/translate.ts`) and the in-page
 * translation host in the composition root send it. It was a local function in `index.ts` until the
 * page moved; a copy in the page would be a second place that has to agree about headers and bodies.
 */

import { net } from 'electron'

import type { ProviderConfig } from '../shared/types'
import { translateBody, translateEndpoint, translateResult, type TranslateInto } from './translate'

export const requestTranslation = async (
  provider: ProviderConfig,
  model: string,
  text: string,
  into: TranslateInto,
  noAnswer: string
): Promise<{ translated?: string; error?: string }> => {
  try {
    const response = await net.fetch(translateEndpoint(provider.baseUrl, provider.protocol), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(provider.protocol === 'anthropic-messages'
          ? { 'x-api-key': provider.apiKey, 'anthropic-version': '2023-06-01' }
          : { authorization: `Bearer ${provider.apiKey}` })
      },
      body: JSON.stringify(translateBody(provider.protocol, model, text, into))
    })
    if (!response.ok) return { error: `HTTP ${response.status}: ${(await response.text()).slice(0, 200)}` }
    const translated = translateResult(provider.protocol, await response.json())
    return translated === null ? { error: noAnswer } : { translated }
  } catch (error) {
    return { error: (error as Error).message }
  }
}
