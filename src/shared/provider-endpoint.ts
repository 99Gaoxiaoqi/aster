/**
 * Where a provider's requests go, in one place.
 *
 * The convention: a base URL ends at the version segment - `https://api.openai.com/v1`,
 * `https://api.anthropic.com/v1`. That is what the shipped default already is, what the model list
 * (`…/v1/models`) has always assumed, and what the translation path already did.
 *
 * It used to be a convention in two places and an exception in a third: the OpenAI chat runner appended
 * `/chat/completions` to the base URL, the translator appended `/messages` or `/chat/completions` to the
 * same base URL, and the Anthropic runner appended `/v1/messages`. With the default-shaped base URL the
 * Anthropic runner asked for `/v1/v1/messages`; with a gateway base URL ending in `/api` the translator
 * asked for `/api/messages`. Either way one feature was 404 whichever shape the person typed, which is
 * exactly what the owner hit while configuring a gateway.
 *
 * Two functions, because two things are shared: the rule for what a base URL is, and the rule for what
 * hangs off it. A call site that spells a path itself is a call site that can drift back.
 */

export type ProviderProtocol = 'openai-chat' | 'anthropic-messages'

/** The one default, named so the schema and the store cannot disagree about it. */
export const DEFAULT_PROVIDER_BASE_URL = 'https://api.openai.com/v1'

/**
 * A base URL that ends at a version segment, e.g. `v1`, `v3`, `V2`.
 *
 * A gateway may serve its API under a version of its own, so any `v<digits>` segment counts as the
 * version rather than only `v1`. An address that names no version is treated as one that stops short of
 * it, which is the stored shape the previous translator already assumed.
 */
const VERSION_SEGMENT = /\/v\d+$/i

/**
 * Trim, drop trailing slashes, and put a version segment back when the address names none.
 *
 * This is the migration, and it is deliberately a normalization rather than a rewrite of stored files:
 * a profile saved before this rule (`https://claude.jlcops.com/api`) is read as `/api/v1` from now on,
 * which is the address the translator was already using successfully, so the person who typed `/api` to
 * keep the agent working does not lose the agent when the runner stops adding `/v1` itself. An address
 * that already ends at a version - including any gateway's own `v3` - is left exactly as it is.
 */
export const normalizeProviderBaseUrl = (raw: string): string => {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (trimmed === '') return ''
  return VERSION_SEGMENT.test(trimmed) ? trimmed : `${trimmed}/v1`
}

/** The chat endpoint for a protocol: `<base>/messages` or `<base>/chat/completions`. */
export const providerEndpoint = (baseUrl: string, protocol: ProviderProtocol): string => {
  const base = normalizeProviderBaseUrl(baseUrl)
  return protocol === 'anthropic-messages' ? `${base}/messages` : `${base}/chat/completions`
}

/** The model-list endpoint: `<base>/models`. Same convention, so it moved here with the others. */
export const providerModelsEndpoint = (baseUrl: string): string =>
  `${normalizeProviderBaseUrl(baseUrl)}/models`

/**
 * Whether normalization changed what the person typed.
 *
 * The settings page shows the resolved endpoint, and it has to say when it added the version: an
 * address the app quietly rewrites is an address whose 404 has no visible cause. Trailing slashes are
 * not "adjusted" - they are the same address, and saying otherwise would make the notice noise.
 */
export const providerBaseWasAdjusted = (raw: string): boolean => {
  const typed = raw.trim().replace(/\/+$/, '')
  return typed !== '' && normalizeProviderBaseUrl(raw) !== typed
}
