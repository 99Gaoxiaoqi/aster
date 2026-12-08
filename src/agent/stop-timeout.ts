/**
 * Stopping a run has to end, and it has to say what it could not end.
 *
 * Today `stop()` increments a generation counter, aborts an AbortController, and returns
 * `{ stopped: true }` immediately. Everything that is already inside a tool call keeps running: an MCP
 * request with no timeout, a capture on a page that never finishes loading, a fetch that is waiting on a
 * server that went quiet. The run looks stopped - the status is `idle`, the UI says stopped - and the work
 * does not.
 *
 * Two things are wrong with that, and only one of them is about performance:
 *
 *   The user is told something that is not true. "Stopped" means the machine has stopped doing the thing.
 *
 *   The *next* prompt starts while the previous one is still running, which is how one stuck call becomes
 *   two interleaved transcripts sharing one tab.
 *
 * So a stop gets a budget, and when the budget runs out the answer is `gave-up` with the names of what is
 * still running. That answer can be shown; "false" cannot be explained.
 */

export type StopOutcome =
  | { status: 'stopped'; waitedMs: number }
  | { status: 'nothing-to-stop'; waitedMs: number }
  | { status: 'gave-up'; waitedMs: number; pending: string[] }

export interface PendingWork {
  /** A name a person can act on: `screenshot_tab`, `mcp:playwright/navigate`, … */
  name: string
  work: Promise<unknown>
}

/**
 * Two seconds.
 *
 * Long enough for a capture or a small request to unwind when the abort actually works, short enough that
 * the UI can still show its own "stopping…" state rather than freezing. A stop that takes longer than this
 * is not going to succeed by waiting.
 */
export const STOP_BUDGET_MS = 2000

const sleep = (ms: number): Promise<'timeout'> => new Promise((resolve) => setTimeout(() => resolve('timeout'), ms))

/**
 * Wait, but not forever, and report what did not finish.
 *
 * `outcome` is a race between "every piece of work settles" and "the budget expires". The budget is a single
 * deadline for the whole stop, not one per item: five stuck calls should not add up to ten seconds of a UI
 * that looks frozen.
 *
 * The `pending` names are reported even though the caller could compute them - a caller that has to
 * recompute them will, eventually, not bother, and a stop that silently gives up is the defect this file is
 * about.
 */
export const stopWithin = async (work: readonly PendingWork[], budgetMs: number = STOP_BUDGET_MS): Promise<StopOutcome> => {
  if (work.length === 0) return { status: 'nothing-to-stop', waitedMs: 0 }

  const startedAt = Date.now()
  const settled = new Set<string>()
  for (const item of work) {
    // A rejection is still "finished": the point of this wait is that the work is no longer running, not
    // that it succeeded. Swallowing it here keeps one failed tool from rejecting the stop itself.
    void item.work.then(
      () => settled.add(item.name),
      () => settled.add(item.name),
    )
  }

  const all = Promise.all(work.map((item) => item.work.catch(() => undefined))).then(() => 'done' as const)
  const raced = await Promise.race([all, sleep(budgetMs)])
  const waitedMs = Date.now() - startedAt

  if (raced === 'done') return { status: 'stopped', waitedMs }

  return {
    status: 'gave-up',
    waitedMs,
    pending: work.filter((item) => !settled.has(item.name)).map((item) => item.name),
  }
}

/**
 * The sentence to show.
 *
 * `gave-up` deliberately names the work: "stopped" followed by a still-spinning capture is the kind of
 * statement that makes a user distrust every other status in the app.
 */
export const describeStop = (outcome: StopOutcome): string => {
  if (outcome.status === 'nothing-to-stop') return 'Nothing was running.'
  if (outcome.status === 'stopped') return 'Stopped.'
  const names = outcome.pending.join(', ')
  return (
    'Stop requested, but ' +
    (outcome.pending.length === 1 ? 'one call is' : outcome.pending.length + ' calls are') +
    ' still running after ' +
    Math.round(outcome.waitedMs) +
    ' ms (' +
    names +
    '). They may finish on their own; the next prompt will start a fresh run either way.'
  )
}

/**
 * What goes in `runtimeError` after a stop - which is "nothing" for every outcome but one.
 *
 * A clean stop is not a problem to report. Writing "Stopped." into the error field put that sentence in the
 * panel's red block, and the panel reads an error as "needs attention": the person who pressed Stop was told,
 * in red, that something was wrong. The card already says the run stopped, from the recorded reason.
 *
 * `gave-up` is different and stays: a call outlived the stop budget and is still running. That is a fact the
 * person cannot see anywhere else, and `describeStop` names the call so it can be acted on.
 */
export const stopRuntimeError = (outcome: StopOutcome): string | undefined =>
  outcome.status === 'gave-up' ? describeStop(outcome) : undefined
