/**
 * Search suggestions for the address bar.
 *
 * The expensive part of this feature is not the parsing, it is the *waiting*: every keystroke is a reason to
 * ask the network, and the answer arrives whenever it feels like it. So the deciding lives here as pure
 * functions - what an answer means, what to do with a useless one - and `fetchSuggestions` takes the fetch
 * implementation as a parameter so it is testable without a network.
 *
 * The rule for whether to ask at all is in `src/shared/search-suggest.ts`, because the renderer needs it too
 * and cannot import from here.
 *
 * Two rules this file exists to enforce:
 *
 *   A bad answer is an empty answer, never an exception. This runs on the typing path: a thrown error there
 *   turns into a broken address bar, and no suggestion is worth that.
 *
 *   A late answer is not an answer. The caller passes a signal; a suggestion that arrives after the user has
 *   moved on would flicker in a list they are reading.
 */
import { SUGGESTION_LIMIT } from '../shared/search-suggest'
import { worthSuggesting } from '../shared/search-suggest'

/** DuckDuckGo is the engine the address bar already uses for searches (`browser-manager.ts:1385`). */
const ENDPOINT = 'https://duckduckgo.com/ac/'

/** How long to wait before giving up and letting the local results stand alone. */
export const SUGGESTION_TIMEOUT_MS = 800

/** The URL to fetch. Encoded, because a query with `&` or `#` in it would otherwise change the request. */
export const suggestEndpoint = (query: string): string => `${ENDPOINT}?q=${encodeURIComponent(query.trim())}&type=list`

/**
 * Turns the engine's body into suggestion texts.
 *
 * The live endpoint does **not** answer in the shape its own documentation suggests. Measured on 2026-11-18:
 *
 *     GET https://duckduckgo.com/ac/?q=rust%20async&type=list
 *     200, content-type: application/javascript   (not JSON, and it parses as JSON anyway)
 *     ["rust async",["rust async","rust async trait","rust async await", …]]
 *
 * That is `[echo, [phrases]]`, not `[{phrase}, …]`. A parser written from the documentation would return one
 * entry, then drop it as the echo of the query, and the feature would look broken with no error anywhere.
 * Both shapes are accepted here, and the real body is a test fixture.
 *
 * Anything else - an HTML error page, a captcha, a truncated body - is not an error condition to report, it is
 * simply nothing to show: the address bar keeps working with the history results it already has.
 *
 * The query itself is dropped from the list: the user can see what they typed, and repeating it steals a row
 * from a word they might have meant.
 */
export const parseSuggestions = (body: string, query: string, limit: number = SUGGESTION_LIMIT): string[] => {
  // A limit of zero means none. Writing it as `out.length >= limit` inside the loop let the first entry
  // through, because the check ran after the push - "no suggestions" would have shown one.
  if (limit <= 0) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  // `[echo, [phrases]]` - what the endpoint actually sends. The echo is discarded; only the inner list counts.
  const entries: unknown[] =
    parsed.length === 2 && typeof parsed[0] === 'string' && Array.isArray(parsed[1]) ? (parsed[1] as unknown[]) : parsed

  const seen = new Set<string>()
  const echo = query.trim().toLowerCase()
  const out: string[] = []
  for (const entry of entries) {
    const phrase =
      typeof entry === 'string'
        ? entry
        : entry !== null && typeof entry === 'object' && typeof (entry as { phrase?: unknown }).phrase === 'string'
          ? (entry as { phrase: string }).phrase
          : null
    if (phrase === null) continue
    const text = phrase.trim()
    if (text === '') continue
    const key = text.toLowerCase()
    if (key === echo) continue
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= limit) break
  }
  return out
}

/** What the caller must provide; `Response` and `AbortController` come from the runtime, not from here. */
export interface FetchLike {
  (url: string, init: { signal: unknown; headers?: Record<string, string> }): Promise<{ ok: boolean; text: () => Promise<string> }>
}

/**
 * Fetches suggestions, and never throws.
 *
 * Every failure path returns `[]`: the engine is down, the timeout fired, the body was an error page, the
 * user is offline. The address bar has history results of its own, and an empty engine answer means "no
 * extra rows", which is a state the UI already has to handle.
 */
export const fetchSuggestions = async (
  fetchImpl: FetchLike,
  query: string,
  options: { signal: unknown; limit?: number; timeoutMs?: number }
): Promise<string[]> => {
  // Checked here as well as in the renderer: the renderer decides whether to ask, this decides whether to
  // spend a request. A caller that forgets the first check must not turn typing into a request per keystroke.
  if (!worthSuggesting(query)) return []
  try {
    const response = await fetchImpl(suggestEndpoint(query), {
      signal: options.signal,
      // The endpoint answers in JSON; without this some deployments return an HTML shell.
      headers: { accept: 'application/json' }
    })
    if (!response.ok) return []
    return parseSuggestions(await response.text(), query, options.limit ?? SUGGESTION_LIMIT)
  } catch {
    // Abort, timeout, DNS failure, TLS failure, a body that dies mid-transfer - all the same to the user.
    return []
  }
}
