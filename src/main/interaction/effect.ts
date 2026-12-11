/**
 * What an action did, decided from signals the caller collected - not from waiting inside this module.
 *
 * The four states are fixed by the interaction contract (see `docs/../design-interaction-trio.md` §2.2,
 * which follows the browser MCP's `effect`): `navigated`, `changed`, `none`, `unknown`. The distinction
 * that matters most here is `none` versus `changed`: "the control did nothing" and "the page reacted" look
 * the same to a model that only gets a success flag, and a model that reads `none` as success clicks again.
 *
 * ## Why this is a pure function
 *
 * Timing lives in the caller (it owns the settle window and the timers). This module receives what was
 * seen and answers what it means, so every rule below can be red-tested by changing one input, with no
 * clock in the test. A judge that ran its own timer would need sleeping tests and would still be unable to
 * represent "the window ended while the page was still moving".
 *
 * ## Where the request numbers come from
 *
 * Not from `webRequest`. Electron allows one listener per `webRequest` event and `installAdblock`
 * (`src/main/index.ts`) already owns all four: a second registration silently replaces the first, which
 * would disable ad-blocking and the identity headers without an error anywhere. The request view therefore
 * arrives through the `NetworkSource` port below, which the network-log collector (#63, CDP) implements.
 * This file deliberately contains no import of `electron` and no mention of the string `webRequest`; a test
 * asserts that, because "we would never" is not a mechanism.
 */

/** One request as the collector saw it. Fields are optional where a still-in-flight request has none. */
export interface NetworkEntryLike {
  readonly requestId: string
  readonly method: string
  readonly url: string
  /** Absent while the request is still in flight (or when it failed before a response). */
  readonly status?: number
  /** Present when the request failed; a failed request is finished like a completed one. */
  readonly failed?: { readonly errorText: string } | string
  readonly resourceType?: string
  readonly ts: number
}

/**
 * What the judge needs from the request log. Deliberately narrow: the collector can be CDP-backed,
 * fake-backed, or absent, and this module does not care which.
 */
export interface NetworkSource {
  /** Whether collection is running for this tab. `false` carries the reason the caller must repeat. */
  readonly available: boolean
  readonly reason?: string
  /** Sequence number of the last request the collector has seen. */
  readonly cursor: number
  /** Requests at or after `sequence`. The collector decides what it keeps (main document + XHR/fetch). */
  entriesAfter(sequence: number): readonly NetworkEntryLike[]
}

export interface EffectSignals {
  /** A main-frame navigation started, or the tab's URL changed, during the window. */
  readonly navigated: boolean
  /** Mutations counted in the window (the caller throttles; this is a count, not a rate). */
  readonly domMutations: number
  /** The page's scroll position changed during the window. */
  readonly scrollChanged?: boolean
  /**
   * Whether the window ended quietly: network idle and DOM silent for the quiet span, before `settleMs`.
   *
   * The caller decides this. This module never infers it from a lack of mutations alone - a page that is
   * still fetching has not settled even if its DOM has not changed yet.
   */
  readonly quiet: boolean
  /** Where to read requests from; `available:false` is a fact the answer must carry through. */
  readonly network: NetworkSource
  /** Sequence the action started at, so only requests this action caused are counted. */
  readonly since: number
}

export type EffectName = 'navigated' | 'changed' | 'none' | 'unknown'

/** Requests after the action, or why the caller cannot know. Never an empty array standing in for "unknown". */
export type RequestsAfter =
  | { readonly available: true; readonly entries: readonly NonIdempotentRequest[] }
  | { readonly available: false; readonly reason: string }

export interface NonIdempotentRequest {
  readonly requestId: string
  readonly method: string
  readonly url: string
  readonly status?: number
}

export interface EffectVerdict {
  readonly effect: EffectName
  /** Present only when the window ended without quiet: the "I did not wait long enough" exit. */
  readonly settled?: false
  /** In-flight requests this action started. Includes fetch/XHR; excludes images (see the collector's scope). */
  readonly pendingRequests: number
  readonly requestsAfter: RequestsAfter
}

const IDEMPOTENT = new Set(['GET', 'HEAD', 'OPTIONS'])

const isPending = (entry: NetworkEntryLike): boolean =>
  entry.status === undefined && entry.failed === undefined

/**
 * Judge one action's effect.
 *
 * Order is the rule, not an implementation detail:
 *
 * 1. **navigated** wins. A document change makes every other signal unreadable in the old document.
 * 2. A window that did not end quietly is **not** `none`. It is `changed` when the page visibly reacted
 *    and `unknown` otherwise, always with `settled: false` - `unknown` is the honest name for "I stopped
 *    watching while it was still moving", and collapsing it into `none` is the silent-failure shape this
 *    module exists to prevent.
 * 3. A quiet window is `changed` if anything moved (DOM, value, scroll) and `none` if nothing did.
 *
 * `pendingRequests` counts what the collector saw start during the window and has not seen finish. The
 * collector's scope decides which request types are visible at all (main document + XHR/fetch); this
 * module must not re-filter by type, because a fetch that is still running is exactly the case a person
 * needs to know about, and "only look at documents" would report zero of them.
 */
export const judgeEffect = (signals: EffectSignals): EffectVerdict => {
  const started = signals.network.available ? signals.network.entriesAfter(signals.since) : []
  const pendingRequests = started.filter(isPending).length

  const requestsAfter: RequestsAfter = signals.network.available
    ? {
        available: true,
        entries: started
          .filter((entry) => !IDEMPOTENT.has(entry.method.toUpperCase()))
          .map((entry) => ({
            requestId: entry.requestId,
            method: entry.method.toUpperCase(),
            url: entry.url,
            ...(entry.status === undefined ? {} : { status: entry.status })
          }))
      }
    : {
        available: false,
        // A collector that is not running must say so where the answer is read. The caller repeats this
        // sentence to the model; an empty list here would read as "this action sent nothing".
        reason: signals.network.reason ?? 'request collection is not running for this tab'
      }

  if (signals.navigated) {
    return { effect: 'navigated', pendingRequests, requestsAfter }
  }

  const moved = signals.domMutations > 0 || signals.scrollChanged === true
  if (!signals.quiet || pendingRequests > 0) {
    return {
      effect: moved ? 'changed' : 'unknown',
      settled: false,
      pendingRequests,
      requestsAfter
    }
  }

  return { effect: moved ? 'changed' : 'none', pendingRequests, requestsAfter }
}

/**
 * One sentence a model can act on. Kept beside the verdict rather than in the caller so the words and the
 * states cannot drift apart: every branch names what to do next, because "none" without a next step is
 * the state that makes a model click again.
 */
export const describeEffect = (verdict: EffectVerdict): string => {
  switch (verdict.effect) {
    case 'navigated':
      return 'The page navigated. Read it again before the next step.'
    case 'changed':
      return verdict.settled === false
        ? `The page reacted, but it was still loading when this returned (${verdict.pendingRequests} request(s) in flight). Wait with expect instead of acting on a half-updated page.`
        : 'The page reacted. This does not mean the task succeeded - check the result you actually need.'
    case 'none':
      return 'The input reached the page and nothing changed. Check whether the control is disabled, covered or the wrong target, and do not repeat the same action.'
    case 'unknown':
      return 'The effect could not be read (the page was still moving when the window ended). Observe again instead of repeating the action.'
  }
}
