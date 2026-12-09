/**
 * The single answer to "can a model request be made?".
 *
 * There are two related facts, and they are deliberately named separately:
 *
 *   providerConfigured      base URL + key + model: the built-in direct/pi provider can take a
 *                           request. CLI engines can be ready without this provider block.
 *   providerTransportReady  base URL + key: a request can be addressed and authenticated, but a
 *                           feature may still have no model to put in it.
 *
 * A page translation can use an explicitly chosen translation model while the conversation model is
 * empty; that is the transport fact plus a non-empty model list, not "the agent is configured". The
 * agent panel and the agent process must use `providerConfigured`, so neither can drift from the
 * other by adding or dropping the model check in its own copy.
 */

import type { ProviderConfig } from './types'

export function providerConfigured(provider: ProviderConfig | null | undefined): provider is ProviderConfig {
  return (
    provider !== undefined &&
    provider !== null &&
    provider.baseUrl.trim() !== '' &&
    provider.apiKey.trim() !== '' &&
    provider.model.trim() !== ''
  )
}

export function providerTransportReady(provider: ProviderConfig | null | undefined): provider is ProviderConfig {
  return provider !== undefined && provider !== null && provider.baseUrl.trim() !== '' && provider.apiKey.trim() !== ''
}
