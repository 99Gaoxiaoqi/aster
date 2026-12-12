/**
 * Why an engine turn failed, as data rather than a sentence.
 *
 * A `503` is a status code that covers several unrelated causes - an unknown model name, an account
 * with no credit left, a gateway that is simply down - and each of them needs a different action from
 * the person reading it. Showing the bare status taught us the wrong one once already: the first
 * reading of a real 503 was "the gateway is down", while the truth was "the model this engine defaults
 * to is not in the relay's list".
 *
 * So main does not write the sentence. It classifies, keeps the engine's own words untouched
 * (`engineSay`), and hands both to the renderer, which owns the language. That split is also what
 * makes it safe to show a Chinese sentence next to an English engine quote without pretending one is
 * the other.
 */

export type EngineFailureCode = 'model-unrecognized' | 'no-credit' | 'gateway' | 'unknown'

export interface EngineFailure {
  readonly code: EngineFailureCode
  /** The HTTP status, when the failure came from a response rather than a process. */
  readonly status?: number
  /** The host the request went to - never the path or the query, which can carry a key. */
  readonly endpointHost: string
  /** The model the turn asked for, so "it is not this model" can be checked by the reader. */
  readonly model: string
  /** What the engine said, verbatim apart from the truncation noted below. */
  readonly engineSay: string
}

/** How much of the engine's own words survives. Past this it is a page of HTML, not a reason. */
export const ENGINE_SAY_LIMIT = 600

/**
 * The engine's words, bounded.
 *
 * Relays sometimes answer with a whole HTML error page. Keeping 600 characters keeps the sentence that
 * names the cause - every real provider message seen so far opens with it - and dropping the rest keeps
 * the panel readable. The ellipsis is not decoration: it says "this was cut", so nobody pastes a
 * fragment into a bug report believing it is the whole reply.
 */
export const engineSayOf = (text: string): string => {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (collapsed === '') return ''
  return collapsed.length <= ENGINE_SAY_LIMIT ? collapsed : collapsed.slice(0, ENGINE_SAY_LIMIT).trimEnd() + '…'
}

/**
 * Which of the four causes an engine's text names.
 *
 * Ordered: the most specific phrase wins, so a message that mentions both an unknown model and the
 * account balance is read as the model problem - that is the one the person can fix in this app.
 */
export const classifyEngineSay = (text: string): EngineFailureCode => {
  const say = text.toLowerCase()
  if (/unrecognized_model|not found|unknown model|model_not_found|invalid model|does not exist/.test(say)) {
    return 'model-unrecognized'
  }
  if (/no available accounts|insufficient|balance|quota|credit|billing|payment required/.test(say)) return 'no-credit'
  if (/econnrefused|enotfound|etimedout|timed out|network|socket hang up|eai_again|service unavailable|bad gateway/.test(say)) {
    return 'gateway'
  }
  return 'unknown'
}

/** The host of an endpoint, or a stable placeholder - never the path, which can carry a key. */
export const endpointHostOf = (url: string): string => {
  try {
    return new URL(url).host
  } catch {
    return 'the configured endpoint'
  }
}
