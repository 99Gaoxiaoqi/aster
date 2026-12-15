import type { AgentState } from '../shared/types'
import { session } from './session-state'

/**
 * The door in front of `session.status`.
 *
 * `#190` measured the field before this file existed: **18 write points in one file, in 12 functions, and
 * nothing anywhere that said which transitions exist**. Every read still says `session.status` - the door
 * is about writes only, so a reader keeps the shape it had and no call site changes because a value became
 * a method (the shell may not hold functions: `tests/session-state.test.ts` ④).
 *
 * ## Why a table, and why *this* table
 *
 * The table below is not the one in the design note. Four of its edges are here because the code actually
 * does them, and a door built from the note's table would throw on ordinary use:
 *
 *   idle -> idle      `configure` writes idle while the shell is already idle - the first configuration
 *                     after boot (:483). It is not a transition, and refusing it stops the process from
 *                     configuring itself; the live loop test found it by never answering at all.
 *   idle -> error     `continueQueue` records the image-switch problem as an error while idle (:674). The
 *                     comment calls that branch unreachable today; it is still the code's chosen ending for
 *                     it, so refusing the edge would turn "keep the message and say why" into a crash.
 *   error -> running  a new prompt after a failed run does not pass through idle. `beginPrompt` only
 *                     refuses while running or starting (:562), so `startPrompt` writes running straight
 *                     out of error (:610). The note's "error must go through idle first" describes
 *                     `run()`'s own retry rule (:1073 returns after recording), not the person's retry.
 *   running -> running  `run()` writes running at the top of every model/tool round (:1080), so any turn
 *                     that uses a tool passes through this edge a second time. `tests/agent-loop-live`
 *                     reddens if this edge is removed, which is how it was confirmed rather than argued.
 *
 * `error -> running` is the one edge no test used to exercise: with it refused, the only red file was this
 * door's own table test. `tests/agent-status-retry` now drives a real failing run and a real retry, so the
 * edge is witnessed by behaviour instead of by reading `beginPrompt`.
 *
 * The edges that are refused are the ones with no call site and no reason to acquire one: `error -> error`,
 * and anything written by something other than this file. Refused means thrown, not ignored - a status that
 * silently stays behind is exactly the failure this door exists to make visible.
 *
 * ## What it does not do
 *
 * No `emitState()`: publishing is a separate act that some call sites deliberately skip or defer (stop with
 * `deferEmit`, the skill flows that publish once at the end). Folding it in here would change when the page
 * hears about a status, which is a behaviour change this slice does not make.
 *
 * Not in this door yet: `transcript` / `chat` / `wireHistory`. Those write points are mostly *growth*
 * (streaming patches, appends) rather than transitions, and `#190`'s second cut takes them with their own
 * `appendUnchecked` / `patchUnchecked` exits. Building an exit with no caller today would be a back door
 * nobody has audited.
 */
export type SessionStatus = 'idle' | 'running' | 'error'

/** Edges the code takes today, each one witnessed by a call site. `starting` is never written by this process. */
const ALLOWED: Record<SessionStatus, readonly SessionStatus[]> = {
  idle: ['idle', 'running', 'error'],
  running: ['idle', 'running', 'error'],
  error: ['idle', 'running']
}

/**
 * Every write to `session.status` in this process goes through here.
 *
 * `why` names the call site ("stop", "openChat"), and it is only used when the edge is refused: the
 * message has to say *who* wanted the move, or the next reader is left with "a transition was illegal"
 * and 18 candidates. It is not a log line and nothing reads it on the happy path.
 */
export function setStatus(next: SessionStatus, why: string): void {
  const previous = session.status as AgentState['status']
  if (previous !== 'idle' && previous !== 'running' && previous !== 'error') {
    // `starting` exists in the shared type and is never written by the agent process. If that changes, it
    // arrives here as an unhandled state rather than as a value this table quietly allows.
    throw new Error(`${why}: session.status was '${previous}', which this process does not write; add its edges before using it`)
  }
  if (!ALLOWED[previous].includes(next)) {
    throw new Error(`${why}: refusing ${previous} -> ${next}; the legal edges from '${previous}' are ${ALLOWED[previous].join(', ')}`)
  }
  session.status = next
}
