/**
 * The search services `web_search` can go through, and the wire shapes they answer with.
 *
 * One tool, several services: a model learns one search tool and keeps it; which service is behind
 * it is the person's choice in Settings, not a second tool to learn. Everything here is pure so the
 * request a provider receives and the result the model sees can be tested without a network.
 *
 * The two services differ in more than an address:
 *
 *   DeepSeek    `POST /v1/tools/search` with `{ query, count }`, and its result text is `summary`
 *               (the docs changed from `snippet`); this app accepts both rather than pick a version.
 *   Perplexity  `POST /search` with `{ query, max_results }`, each result carrying `snippet`.
 *
 * Keys are per service and are not the model provider's key. A search service that borrowed the
 * conversation's key would silently search with whichever provider happened to be configured, and
 * "the key was not valid for search" is not a thing a person should have to work out from a 401.
 */

export const SEARCH_PROVIDERS = ['deepseek', 'perplexity'] as const

export type SearchProviderId = (typeof SEARCH_PROVIDERS)[number]

export interface SearchResult {
  readonly title: string
  readonly url: string
  readonly snippet: string
  readonly date?: string
}

/** What the agent process needs: the chosen service and its key. Empty key means "do not offer the tool". */
export interface SearchConfig {
  readonly provider: SearchProviderId
  readonly key: string
}

/** One service as Settings shows it: whether a key is stored. The key itself never crosses IPC. */
export interface SearchProviderState {
  readonly id: SearchProviderId
  readonly connected: boolean
}

export interface SearchState {
  readonly provider: SearchProviderId
  readonly available: boolean
  readonly providers: readonly SearchProviderState[]
}

/** The file `search.json` holds. `provider` is the choice; `keys` holds a key per service. */
export interface SearchFile {
  provider?: SearchProviderId
  keys?: Partial<Record<SearchProviderId, string>>
}

export const isSearchProvider = (value: unknown): value is SearchProviderId =>
  typeof value === 'string' && (SEARCH_PROVIDERS as readonly string[]).includes(value)

/** The chosen service, or the first one when the file names nothing this build knows. */
export const chosenSearchProvider = (file: SearchFile): SearchProviderId =>
  isSearchProvider(file.provider) ? file.provider : SEARCH_PROVIDERS[0]

/** A key trimmed to something a header can carry; anything else is no key at all. */
export const usableSearchKey = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * Read `search.json` into the shape the rest of the app uses.
 *
 * Unknown provider ids and keys for services this build does not have are dropped: a hand-edited or
 * older file must not become a request to a host this code never intended to reach.
 */
export const sanitizeSearchFile = (raw: unknown): SearchFile => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const source = raw as Record<string, unknown>
  const keys: Partial<Record<SearchProviderId, string>> = {}
  const storedKeys =
    typeof source.keys === 'object' && source.keys !== null && !Array.isArray(source.keys)
      ? (source.keys as Record<string, unknown>)
      : {}
  for (const id of SEARCH_PROVIDERS) {
    const key = usableSearchKey(storedKeys[id])
    if (key !== undefined) keys[id] = key
  }
  return {
    ...(isSearchProvider(source.provider) ? { provider: source.provider } : {}),
    ...(Object.keys(keys).length === 0 ? {} : { keys })
  }
}

export const searchStateOf = (file: SearchFile): SearchState => {
  const provider = chosenSearchProvider(file)
  const providers = SEARCH_PROVIDERS.map((id) => ({ id, connected: usableSearchKey(file.keys?.[id]) !== undefined }))
  return {
    provider,
    available: providers.some((entry) => entry.id === provider && entry.connected),
    providers
  }
}

export const searchConfigOf = (file: SearchFile): SearchConfig | null => {
  const provider = chosenSearchProvider(file)
  const key = usableSearchKey(file.keys?.[provider])
  return key === undefined ? null : { provider, key }
}

/** Services differ in how much query they take; a 400 from a truncation limit is not a useful answer. */
export const clampSearchQuery = (provider: SearchProviderId, query: string): string =>
  query.trim().slice(0, provider === 'deepseek' ? 128 : 400)

/** One request to twenty results, whatever a model asks for. */
export const clampResultCount = (count: number | undefined): number => {
  if (count === undefined || !Number.isFinite(count)) return 8
  return Math.min(Math.max(Math.round(count), 1), 20)
}

export const searchEndpoint = (provider: SearchProviderId): string =>
  provider === 'perplexity' ? 'https://api.perplexity.ai/search' : 'https://api.deepseek.com/v1/tools/search'

export const searchRequestBody = (
  provider: SearchProviderId,
  query: string,
  count: number | undefined
): { query: string; count?: number; max_results?: number } =>
  provider === 'perplexity'
    ? { query: clampSearchQuery(provider, query), max_results: clampResultCount(count) }
    : { query: clampSearchQuery(provider, query), count: clampResultCount(count) }

/**
 * Read a provider's answer. Malformed entries are dropped rather than turned into links with no
 * address: a search result the model cannot open is worse than one fewer result.
 *
 * The answer is not trusted to be an object (an HTML error page parses as `null`), and a missing
 * list is an empty list here; the caller decides whether "no results" is worth an error sentence.
 */
export const parseSearchResults = (provider: SearchProviderId, payload: unknown): SearchResult[] => {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return []
  const results = (payload as Record<string, unknown>).results
  if (!Array.isArray(results)) return []
  const parsed: SearchResult[] = []
  for (const entry of results) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const url = typeof record.url === 'string' ? record.url.trim() : ''
    if (!/^https?:\/\//i.test(url)) continue
    const title = (typeof record.title === 'string' ? record.title : url).trim() || url
    // DeepSeek's results document `summary`; older responses carried `snippet`. Both are the one field
    // the model reads, so accept either and never report the field name as the snippet.
    const snippet =
      provider === 'deepseek'
        ? typeof record.summary === 'string'
          ? record.summary
          : typeof record.snippet === 'string'
            ? record.snippet
            : ''
        : typeof record.snippet === 'string'
          ? record.snippet
          : ''
    parsed.push({
      title,
      url,
      snippet: snippet.trim().slice(0, 1_200),
      ...(typeof record.date === 'string' && record.date.trim() !== '' ? { date: record.date } : {})
    })
  }
  return parsed
}
