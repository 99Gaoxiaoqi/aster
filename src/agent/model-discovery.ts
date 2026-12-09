/**
 * The models a provider actually offers, read from its `/models` endpoint.
 *
 * Aster's settings hold one model id, but a provider usually lists many. Without a look, the menu can
 * only offer the one that was typed there, so a model released after the app was built is invisible.
 * The look is deliberately forgiving: it is a convenience in front of a working configuration, never
 * a requirement, so a slow endpoint, a proxy that hangs, or an API that does not implement `/models`
 * all end in "the configured model, unchanged" rather than an error.
 *
 * The cache is per process and five minutes: providers change their list rarely, while a settings
 * page opened twice in a minute must not pay the network twice.
 */
import { createHash } from 'node:crypto'
import { providerModelsEndpoint } from '../shared/provider-endpoint'
import { providerTransportReady } from '../shared/provider-readiness'
import type { ProviderConfig } from '../shared/types'
import type { DiscoveredModel } from '../shared/engines'

const CACHE_TTL_MS = 5 * 60_000
const REQUEST_TIMEOUT_MS = 8_000

export interface FetchLike {
  (url: string, init: { headers: Record<string, string>; signal: AbortSignal }): Promise<{
    ok: boolean
    status?: number
    json(): Promise<unknown>
  }>
}

interface CachedList {
  at: number
  models: DiscoveredModel[]
}

const cache = new Map<string, CachedList>()
/** A look already under way, so two runners asking at once pay one request. */
const inFlight = new Map<string, Promise<DiscoveredModel[]>>()

/** Forget every list. A provider change (endpoint or key) invalidates all of them. */
export const forgetDiscoveredModels = (): void => {
  cache.clear()
  inFlight.clear()
}

/** `${baseUrl}/models`, with the base URL normalized to the version segment like every other path. */
export const modelsEndpoint = (baseUrl: string): string => providerModelsEndpoint(baseUrl)

/** The header a provider's list requires. Mirrors the headers the runners send. */
export const modelsHeaders = (provider: ProviderConfig): Record<string, string> =>
  provider.protocol === 'anthropic-messages'
    ? {
        'x-api-key': provider.apiKey,
        'anthropic-version': '2023-06-01',
        accept: 'application/json'
      }
    : {
        authorization: `Bearer ${provider.apiKey}`,
        accept: 'application/json'
      }

const levelsOf = (entry: Record<string, unknown>): readonly string[] | undefined => {
  const raw = entry.effort_levels ?? entry.effortLevels
  if (!Array.isArray(raw)) return undefined
  return raw.filter((value): value is string => typeof value === 'string' && value !== '')
}

/**
 * Both wire families answer with `{ data: [{ id, ... }] }`; a plain array is accepted too because
 * some self-hosted gateways answer that way. Anything else is "no list", not a crash.
 */
export const parseModelList = (raw: unknown): DiscoveredModel[] => {
  let list: readonly unknown[] = []
  if (Array.isArray(raw)) list = raw
  else if (raw !== null && typeof raw === 'object' && 'data' in raw && Array.isArray(raw.data)) list = raw.data
  const models: DiscoveredModel[] = []
  const seen = new Set<string>()
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    const name = typeof record.display_name === 'string' ? record.display_name : typeof record.name === 'string' ? record.name : undefined
    const effortLevels = levelsOf(record)
    const defaultEffort = typeof record.default_effort === 'string' ? record.default_effort : undefined
    models.push({
      id,
      ...(name?.trim() ? { name } : {}),
      ...(effortLevels === undefined ? {} : { effortLevels }),
      ...(defaultEffort ? { defaultEffort } : {})
    })
  }
  return models
}

/** The same endpoint can be a different account: the key is part of what a list belongs to. */
const cacheKey = (provider: ProviderConfig): string => {
  const credential = createHash('sha256')
    .update(`${provider.protocol}\u0000${provider.apiKey}`)
    .digest('hex')
    .slice(0, 24)
  return `${provider.protocol}\u0000${provider.baseUrl.trim().replace(/\/+$/, '')}\u0000${credential}`
}

/**
 * The provider's models, from the last five minutes when there is one. Never throws: a failure
 * returns an empty list so the caller keeps the configured model.
 */
export const discoverProviderModels = async (
  provider: ProviderConfig,
  options: {
    fetch?: FetchLike
    now?: () => number
    timeoutMs?: number
    fresh?: boolean
  } = {}
): Promise<DiscoveredModel[]> => {
  if (!providerTransportReady(provider)) return []
  const key = cacheKey(provider)
  const now = options.now?.() ?? Date.now()
  const kept = cache.get(key)
  if (!options.fresh && kept !== undefined && now - kept.at < CACHE_TTL_MS) return kept.models
  const underway = inFlight.get(key)
  if (!options.fresh && underway !== undefined) return underway

  const fetcher: FetchLike =
    options.fetch ??
    ((url, init) => (globalThis.fetch as unknown as FetchLike)(url, init))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? REQUEST_TIMEOUT_MS)
  const look = (async (): Promise<DiscoveredModel[]> => {
    try {
      const response = await fetcher(modelsEndpoint(provider.baseUrl), {
        headers: modelsHeaders(provider),
        signal: controller.signal
      })
      if (!response.ok) return []
      const models = parseModelList(await response.json())
      if (models.length > 0) cache.set(key, { at: now, models })
      return models
    } catch {
      // The configured model still works; discovery is what failed.
      return []
    } finally {
      clearTimeout(timer)
      inFlight.delete(key)
    }
  })()
  inFlight.set(key, look)
  return look
}
