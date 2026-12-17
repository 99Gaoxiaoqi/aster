/**
 * The failure a run ended with, kept in one place.
 *
 * Two facts describe the same moment: the message (a string, for logs and for anything that only
 * prints) and the structured failure (for the panel, which names the cause, model, status and host).
 * They are set together and cleared together, because a panel showing one of them from an older run is
 * exactly the stale-explanation bug this pair is meant to prevent.
 *
 * Both facts live in the session shell (`./session-state`), not here: `#106` moved run state into that
 * object one concept at a time, and a module-level `let` in this file would be a second ledger for the
 * same field - the failure would survive a chat switch that cleared the message. So this module is a
 * *writer*, not a store: every function below assigns `session.runtimeError` and `session.runtimeFailure`
 * and nothing else. There are no module-level `let`s here, deliberately, and `tests/session-state.test.ts`
 * pins this file as the second importer of the shell with that reason.
 *
 * Why the pair is written here rather than at each of the seventeen call sites: the call sites used to
 * assign `session.runtimeError` directly, which is how the two could drift - a new site sets the message
 * and forgets the failure, and the panel shows the previous run's cause under this run's text.
 */
import { EngineFailureError } from './engines/direct'
import type { AgentState } from '../shared/types'
import type { EngineFailure } from '../shared/engine-failure'
import { session } from './session-state'

/**
 * The message alone. Clears the structured failure, because a message with no failure behind it is a
 * different fact from the previous run's failure, and keeping the old one would pair this run's words
 * with last run's cause.
 */
export const setRuntimeError = (next: string | undefined): void => {
  session.runtimeError = next
  session.runtimeFailure = undefined
}

/** The two fields a state carries, or nothing: one line at the call site, one place that decides. */
export const runtimeErrorFields = (): Pick<AgentState, 'error' | 'failure'> => ({
  ...(session.runtimeError === undefined ? {} : { error: session.runtimeError }),
  ...(session.runtimeFailure === undefined ? {} : { failure: session.runtimeFailure })
})

/** An unknown throw, as a string. One spelling, because three copies of this ternary already exist here. */
export const errorMessageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** A throw from a run: its message, and the structured failure when the engine produced one. */
export const setRuntimeFailure = (error: unknown): void => {
  session.runtimeError = errorMessageOf(error)
  session.runtimeFailure = error instanceof EngineFailureError ? error.failure : undefined
}

/** Record a failure the caller already classified (the pi SDK path supplies its own failure data). */
export const setRuntimeFailureValue = (message: string, failure: EngineFailure | undefined): void => {
  session.runtimeError = message
  session.runtimeFailure = failure
}
