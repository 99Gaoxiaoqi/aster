/**
 * What an agent is doing with a page, as a table rather than a chain of `if`s.
 *
 * The renderer already carries three fields per tab - holder (`ownership`), `busy`, `error` - and they cannot
 * express the distinction that matters most when a run goes wrong: a tab where the agent is *waiting for a
 * person to answer something* looks exactly like a tab where it is *sitting still*. Both are
 * `busy: false, error: null`. The two need different buttons and different timeouts, so the state has to be
 * named explicitly rather than inferred from a combination of booleans at every call site.
 *
 * Every (state, event) cell in `TRANSITIONS` is filled in. A cell that is not a legal move carries a machine
 * readable `code` plus a sentence: "not written down" and "deliberately refused" are different things, and only
 * the second one can be tested. The code is what the UI branches on; the sentence is what a person reads.
 *
 * ## Two facts about a tab, not one
 *
 * `agentOwned` and `agent` answer different questions and must not collapse into one boolean:
 *
 *   agentOwned   where this tab came from - did the agent open it (survives a restart)
 *   holder       who is driving it *right now* - `OWNER_OF` below
 *
 * This module models the second one only. A tab the agent opened and the user took over is
 * `{ origin: 'agent', holder: 'user' }`, never a single `false`. The state below is not persisted: it describes
 * a running agent, and a restart ends whatever was running.
 */

export type AgentState = 'idle' | 'running' | 'awaiting-input' | 'error' | 'taken-over' | 'done' | 'stopped'

export type AgentEvent =
  | 'task:start'
  | 'task:finish'
  | 'task:fail'
  | 'input:request'
  | 'input:answer'
  | 'user:takeover'
  | 'user:release'
  | 'user:seen'
  | 'user:stop'
  | 'session:reset'

/** Who is driving the page right now. There is no third value: "nobody" would be a bug, not a state. */
export type AgentHolder = 'agent' | 'user'

/**
 * Why a move was refused, as a value rather than a sentence.
 *
 * The UI needs to say different things for "the agent is not driving this page" and "the user is already
 * holding it", and it cannot branch on prose.
 */
export type RefusalCode =
  | 'no-such-transition'
  | 'round-already-running'
  | 'no-round-running'
  | 'nothing-asked'
  | 'question-pending'
  | 'user-holds-page'
  | 'not-holding-page'
  | 'agent-not-driving'
  | 'already-held'
  // `user:seen` outside `done` is not a no-op: there is no unread result to clear, and saying so out loud is
  // the difference between "nothing to clear" and "the clear was dropped on the floor".
  | 'nothing-unread'

export const AGENT_STATES: readonly AgentState[] = ['idle', 'running', 'awaiting-input', 'error', 'taken-over', 'done', 'stopped']

export const AGENT_EVENTS: readonly AgentEvent[] = [
  'task:start',
  'task:finish',
  'task:fail',
  'input:request',
  'input:answer',
  'user:takeover',
  'user:release',
  'user:seen',
  'user:stop',
  'session:reset'
]

export type Transition =
  | { from: AgentState; event: AgentEvent; to: AgentState; why: string }
  | { from: AgentState; event: AgentEvent; code: RefusalCode; why: string }

/** Current holder per state. Origin (`agentOwned`) is a separate fact and is deliberately absent. */
export const OWNER_OF: Readonly<Record<AgentState, AgentHolder>> = {
  idle: 'agent',
  running: 'agent',
  'awaiting-input': 'agent',
  error: 'agent',
  'taken-over': 'user',
  // The agent still holds the page in both terminal-for-now states: an unread result and a stopped round are
  // the agent's tab, not the user's - only `user:takeover` moves the holder.
  done: 'agent',
  stopped: 'agent'
}

/**
 * Whether a new round may begin from here. Waiting for an answer is deliberately not "yes": a second round
 * would race the first one's question, and whichever answer arrived last would silently decide what the page
 * shows.
 */
export const CAN_START_ROUND: Readonly<Record<AgentState, boolean>> = {
  idle: true,
  running: false,
  'awaiting-input': false,
  error: true,
  'taken-over': false,
  // The result is unread, but nothing is in flight: a new round may begin, and starting one makes the old
  // result moot rather than leaving a stale "unread" mark beside fresh work.
  done: true,
  // Stopped ends the working, not the page: the agent may start again whenever it is asked to.
  stopped: true
}

/**
 * The states a stopped round has to settle, and the event that settles them.
 *
 * Only these two: a stop ends work that is in progress. error is already final, and done is a result
 * nobody has read yet - stopping must not quietly mark it as read.
 */
export const SETTLED_BY_STOP: readonly AgentState[] = ['running', 'awaiting-input']

export const shouldSettleAfterStop = (state: AgentState): boolean => SETTLED_BY_STOP.includes(state)

/**
 * The event a stop sends.
 *
 * Its own event, not `session:reset`. A reset means "forget this page's round and start over"; a stop means
 * "this round ended because the person said so", and the two read differently on the strip. `session:reset`
 * is also emitted by nothing in the app today, so borrowing it would leave two meanings on one name the day
 * somebody wires a new-chat reset.
 */
export const SETTLE_EVENT_ON_STOP = 'user:stop' as const

/** What the user is told, one sentence per state. A new state cannot ship without an answer. */
export const LABEL: Readonly<Record<AgentState, string>> = {
  idle: 'Ready',
  running: 'Working',
  'awaiting-input': 'Waiting for you',
  error: 'Stopped with an error',
  'taken-over': 'You took over',
  done: 'Finished, unread',
  stopped: 'Stopped'
}

export const TRANSITIONS: readonly Transition[] = [
  { from: 'idle', event: 'task:start', to: 'running', why: 'a round begins' },
  { from: 'idle', event: 'task:finish', code: 'no-round-running', why: 'nothing is running, so there is nothing to finish' },
  { from: 'idle', event: 'task:fail', code: 'no-round-running', why: 'nothing is running, so there is nothing to fail' },
  { from: 'idle', event: 'input:request', code: 'no-round-running', why: 'an agent that is not running cannot ask a question' },
  { from: 'idle', event: 'input:answer', code: 'nothing-asked', why: 'no question is open' },
  { from: 'idle', event: 'user:takeover', to: 'taken-over', why: 'the user may take the page at any time' },
  { from: 'idle', event: 'user:release', code: 'not-holding-page', why: 'the user is not holding this page' },
  { from: 'idle', event: 'user:stop', code: 'no-round-running', why: 'nothing is running, so there is nothing to stop' },
  { from: 'idle', event: 'session:reset', to: 'idle', why: 'resetting an idle page changes nothing, and saying so keeps the table total' },
  { from: 'idle', event: 'user:seen', code: 'nothing-unread', why: 'there is no unread result on an idle page' },

  { from: 'running', event: 'task:start', code: 'round-already-running', why: 'a second round would interleave its steps with the first' },
  { from: 'running', event: 'task:finish', to: 'done', why: 'the round completed and its result has not been read yet' },
  { from: 'running', event: 'task:fail', to: 'error', why: 'the round stopped with an error the user can read' },
  { from: 'running', event: 'input:request', to: 'awaiting-input', why: 'the agent needs an answer before it continues' },
  { from: 'running', event: 'input:answer', code: 'nothing-asked', why: 'no question is open' },
  { from: 'running', event: 'user:takeover', to: 'taken-over', why: 'the user may interrupt a running round' },
  { from: 'running', event: 'user:release', code: 'not-holding-page', why: 'the user is not holding this page' },
  { from: 'running', event: 'user:stop', to: 'stopped', why: 'the person stopped the round' },
  { from: 'running', event: 'session:reset', to: 'idle', why: 'a reset abandons the round' },
  { from: 'running', event: 'user:seen', code: 'nothing-unread', why: 'there is no result to read while the round is still running' },

  { from: 'awaiting-input', event: 'task:start', code: 'question-pending', why: 'the open question belongs to the round that is still waiting' },
  { from: 'awaiting-input', event: 'task:finish', code: 'question-pending', why: 'the round cannot finish while it waits on the user' },
  { from: 'awaiting-input', event: 'task:fail', to: 'error', why: 'the question expired or the wait failed' },
  { from: 'awaiting-input', event: 'input:request', code: 'question-pending', why: 'a second question would hide the first one' },
  { from: 'awaiting-input', event: 'input:answer', to: 'running', why: 'the answer lets the round continue' },
  { from: 'awaiting-input', event: 'user:takeover', to: 'taken-over', why: 'the user may take the page at any time' },
  { from: 'awaiting-input', event: 'user:release', code: 'not-holding-page', why: 'the user is not holding this page' },
  { from: 'awaiting-input', event: 'user:stop', to: 'stopped', why: 'the person stopped while the round was waiting on them' },
  { from: 'awaiting-input', event: 'session:reset', to: 'idle', why: 'a reset abandons the question' },
  { from: 'awaiting-input', event: 'user:seen', code: 'nothing-unread', why: 'the question is still open: looking at it does not answer it' },

  { from: 'error', event: 'task:start', to: 'running', why: 'the user may retry after reading the error' },
  { from: 'error', event: 'task:finish', code: 'no-round-running', why: 'the round already ended in an error' },
  { from: 'error', event: 'task:fail', code: 'no-round-running', why: 'the error is already recorded' },
  { from: 'error', event: 'input:request', code: 'no-round-running', why: 'a round that ended cannot ask a question' },
  { from: 'error', event: 'input:answer', code: 'nothing-asked', why: 'no question is open' },
  { from: 'error', event: 'user:takeover', to: 'taken-over', why: 'the user may take the page at any time' },
  { from: 'error', event: 'user:release', code: 'not-holding-page', why: 'the user is not holding this page' },
  { from: 'error', event: 'user:stop', code: 'no-round-running', why: 'the round already ended in an error' },
  { from: 'error', event: 'session:reset', to: 'idle', why: 'a reset clears the error' },
  { from: 'error', event: 'user:seen', code: 'nothing-unread', why: 'an error stays until it is reset: reading it is not dismissing it' },

  // The closed road. `task:finish` and `task:fail` from here are refused on purpose: the round ended when the
  // user took the page, and letting the agent's late report land would flip the holder back to the agent with
  // no `user:release` - a page that reads "Ready" while the user is still holding it. This path is blocked by
  // an explicit rule, not by being absent from the table, because "we closed this" and "nobody wrote it" are
  // different things to whoever reads the table next.
  { from: 'taken-over', event: 'task:start', code: 'user-holds-page', why: 'the page belongs to the user until they hand it back' },
  { from: 'taken-over', event: 'task:finish', code: 'user-holds-page', why: 'the round ended when the user took the page; finishing it now would resume without permission' },
  { from: 'taken-over', event: 'task:fail', code: 'user-holds-page', why: 'the round ended when the user took the page' },
  { from: 'taken-over', event: 'input:request', code: 'agent-not-driving', why: 'the agent is not driving, so it cannot ask anything' },
  { from: 'taken-over', event: 'input:answer', code: 'agent-not-driving', why: 'the agent is not driving' },
  { from: 'taken-over', event: 'user:takeover', code: 'already-held', why: 'the user already holds this page' },
  { from: 'taken-over', event: 'user:release', to: 'idle', why: 'handing the page back leaves the agent ready, not mid-round' },
  { from: 'taken-over', event: 'user:stop', code: 'user-holds-page', why: 'the page belongs to the user until they hand it back' },
  { from: 'taken-over', event: 'session:reset', to: 'idle', why: 'a reset also returns the page to the agent' },
  { from: 'taken-over', event: 'user:seen', code: 'nothing-unread', why: 'the user already holds the page; there is no agent result to read' },

  // The unread result. `task:finish` lands here instead of `idle` so the strip can say "finished, unread": a
  // result nobody has looked at is the one state where the person still owes the page a glance. `user:seen`
  // is the only way out that is not another round or a reset - and it is deliberately the only event that
  // can clear it, because every other transition either starts new work (which makes the old result moot)
  // or abandons the page.
  { from: 'done', event: 'task:start', to: 'running', why: 'a new round begins over the old result' },
  { from: 'done', event: 'task:finish', code: 'no-round-running', why: 'nothing is running: the last round already finished' },
  { from: 'done', event: 'task:fail', code: 'no-round-running', why: 'nothing is running to fail' },
  { from: 'done', event: 'input:request', code: 'no-round-running', why: 'an agent that is not running cannot ask a question' },
  { from: 'done', event: 'input:answer', code: 'nothing-asked', why: 'no question is open' },
  { from: 'done', event: 'user:takeover', to: 'taken-over', why: 'the user may take the page at any time' },
  { from: 'done', event: 'user:release', code: 'not-holding-page', why: 'the user is not holding this page' },
  { from: 'done', event: 'user:seen', to: 'idle', why: 'the person has looked at the result' },
  { from: 'done', event: 'user:stop', code: 'no-round-running', why: 'the round is over; stopping it now would describe work that is already finished' },
  { from: 'done', event: 'session:reset', to: 'idle', why: 'a reset discards the unread result' },

  // Stopped. The round ended because the person said so - not because it failed and not because it finished -
  // so the strip can say that instead of leaving the tab reading "Working" for as long as nobody touches it.
  { from: 'stopped', event: 'task:start', to: 'running', why: 'a new round makes the stopped one moot' },
  { from: 'stopped', event: 'task:finish', code: 'no-round-running', why: 'nothing is running: the round was stopped' },
  { from: 'stopped', event: 'task:fail', code: 'no-round-running', why: 'nothing is running to fail' },
  { from: 'stopped', event: 'input:request', code: 'no-round-running', why: 'an agent that is not running cannot ask a question' },
  { from: 'stopped', event: 'input:answer', code: 'nothing-asked', why: 'no question is open' },
  { from: 'stopped', event: 'user:takeover', to: 'taken-over', why: 'the user may take the page at any time' },
  { from: 'stopped', event: 'user:release', code: 'not-holding-page', why: 'the user is not holding this page' },
  { from: 'stopped', event: 'user:seen', code: 'nothing-unread', why: 'a stop is not a result to read: looking at the page does not undo it' },
  { from: 'stopped', event: 'user:stop', code: 'no-round-running', why: 'there is nothing left to stop' },
  { from: 'stopped', event: 'session:reset', to: 'idle', why: 'a reset clears the stopped mark' }
]

export type NextResult =
  | { ok: true; state: AgentState }
  | { ok: false; state: AgentState; code: RefusalCode; why: string }

const key = (state: AgentState, event: AgentEvent) => `${state}\u0000${event}`

const indexOf = (table: readonly Transition[]) => {
  const index = new Map<string, Transition>()
  for (const rule of table) index.set(key(rule.from, rule.event), rule)
  return index
}

const INDEX = indexOf(TRANSITIONS)

function lookup(table: ReadonlyMap<string, Transition>, state: AgentState, event: AgentEvent): NextResult {
  const rule = table.get(key(state, event))
  if (rule === undefined) {
    return { ok: false, state, code: 'no-such-transition', why: `${state} has no rule for ${event}` }
  }
  if ('code' in rule) return { ok: false, state, code: rule.code, why: rule.why }
  return { ok: true, state: rule.to }
}

/**
 * Applies one event. A refusal returns the state unchanged *and* a code, so a caller cannot treat "nothing
 * happened" as success by ignoring a boolean.
 */
export function next(state: AgentState, event: AgentEvent): NextResult {
  return lookup(INDEX, state, event)
}

export type Presence = { state: AgentState; holder: AgentHolder; canStartRound: boolean; label: string }

export function presenceOf(state: AgentState): Presence {
  return { state, holder: OWNER_OF[state], canStartRound: CAN_START_ROUND[state], label: LABEL[state] }
}

// ---------------------------------------------------------------------------------------------------------
// Gates. Each answers one question about the table, and each can fail.

/** Cells with no rule at all. The table is meant to be total, so this must be empty. */
export function missingCells(): Array<{ state: AgentState; event: AgentEvent }> {
  const found: Array<{ state: AgentState; event: AgentEvent }> = []
  for (const state of AGENT_STATES) {
    for (const event of AGENT_EVENTS) if (!INDEX.has(key(state, event))) found.push({ state, event })
  }
  return found
}

/** States that no sequence of legal moves can reach from `start`. */
export function unreachableStates(start: AgentState = 'idle'): AgentState[] {
  const seen = new Set<AgentState>([start])
  const queue: AgentState[] = [start]
  while (queue.length > 0) {
    const state = queue.shift() as AgentState
    for (const rule of TRANSITIONS) {
      if (rule.from !== state || !('to' in rule)) continue
      if (seen.has(rule.to)) continue
      seen.add(rule.to)
      queue.push(rule.to)
    }
  }
  return AGENT_STATES.filter((state) => !seen.has(state))
}

/** States with no legal way out. Such a page can only be closed. */
export function deadStates(): AgentState[] {
  return AGENT_STATES.filter((state) => !TRANSITIONS.some((rule) => rule.from === state && 'to' in rule))
}

/**
 * The holder may only change on the two events that are about holding. Anything else leaves a page "ready"
 * while the user holds it - the agent would then drive a page it does not own.
 */
export function holderSwitchesWithoutEvent(): Array<{ from: AgentState; event: AgentEvent; to: AgentState }> {
  const found: Array<{ from: AgentState; event: AgentEvent; to: AgentState }> = []
  for (const rule of TRANSITIONS) {
    if (!('to' in rule)) continue
    const changed = OWNER_OF[rule.from] !== OWNER_OF[rule.to]
    // `session:reset` is the third event allowed to move the holder: a reset is the user asking for a clean
    // page, and leaving the agent locked out of a page it just reset would be the same bug in the other
    // direction. Every other event must leave the holder alone.
    const declared =
      rule.event === 'user:takeover' || rule.event === 'user:release' || rule.event === 'session:reset'
    if (changed && !declared) found.push({ from: rule.from, event: rule.event, to: rule.to })
  }
  return found
}

/**
 * Every code used by a refusal must be reachable from the table. A code nobody returns is a message the UI can
 * never show, which means the UI branch for it is untested by construction.
 */
export function usedRefusalCodes(): RefusalCode[] {
  const seen = new Set<RefusalCode>()
  for (const rule of TRANSITIONS) if ('code' in rule) seen.add(rule.code)
  return [...seen].sort()
}

/**
 * Event pairs that land in the same state either way, with every step accepted: safe to batch.
 *
 * `table` is a parameter so a test can hand in a table that does contain one: with the real table every pair
 * turns out to be order sensitive, which means a queue must never reorder anything - a property worth stating
 * exactly, and a function that merely returned nothing could not be distinguished from a broken one.
 */
export function commutingPairs(table: readonly Transition[] = TRANSITIONS): Array<{ a: AgentEvent; b: AgentEvent; state: AgentState }> {
  const index = indexOf(table)
  const found: Array<{ a: AgentEvent; b: AgentEvent; state: AgentState }> = []
  for (const state of AGENT_STATES) {
    for (let i = 0; i < AGENT_EVENTS.length; i++) {
      for (let j = i + 1; j < AGENT_EVENTS.length; j++) {
        const a = AGENT_EVENTS[i]
        const b = AGENT_EVENTS[j]
        if (a === undefined || b === undefined) continue
        const first = lookup(index, state, a)
        const second = lookup(index, state, b)
        if (!first.ok || !second.ok) continue
        const ab = lookup(index, first.state, b)
        const ba = lookup(index, second.state, a)
        if (ab.ok && ba.ok && ab.state === ba.state) found.push({ a, b, state })
      }
    }
  }
  return found
}

/** Event pairs that depend on arrival order. A queue must not reorder these. */
export function orderSensitivePairs(): Array<{ a: AgentEvent; b: AgentEvent; state: AgentState; ab: AgentState; ba: AgentState }> {
  const found: Array<{ a: AgentEvent; b: AgentEvent; state: AgentState; ab: AgentState; ba: AgentState }> = []
  for (const state of AGENT_STATES) {
    for (let i = 0; i < AGENT_EVENTS.length; i++) {
      for (let j = i + 1; j < AGENT_EVENTS.length; j++) {
        const a = AGENT_EVENTS[i]
        const b = AGENT_EVENTS[j]
        if (a === undefined || b === undefined) continue
        const ab = next(next(state, a).state, b)
        const ba = next(next(state, b).state, a)
        if (ab.state !== ba.state || ab.ok !== ba.ok) found.push({ a, b, state, ab: ab.state, ba: ba.state })
      }
    }
  }
  return found
}

/**
 * Runs a sequence, recording each step. A refusal is a fact about the sequence, not an exception: callers that
 * want to fail loudly can look at `ok`.
 */
export function run(
  events: readonly AgentEvent[],
  start: AgentState = 'idle'
): { final: AgentState; steps: Array<{ event: AgentEvent; state: AgentState; ok: boolean; code?: RefusalCode }> } {
  let state = start
  const steps: Array<{ event: AgentEvent; state: AgentState; ok: boolean; code?: RefusalCode }> = []
  for (const event of events) {
    const result = next(state, event)
    if (result.ok) {
      state = result.state
      steps.push({ event, state, ok: true })
    } else {
      steps.push({ event, state, ok: false, code: result.code })
    }
  }
  return { final: state, steps }
}

/** The three fields the renderer has today. `ownership` is the holder, not the origin. */
export type TabAccessFields = { ownership: AgentHolder; busy: boolean; error: string | null }

/**
 * Reads today's three fields as one of the five states, and names what they cannot say.
 *
 * This exists so wiring can start from the fields that already cross the bridge, and so the gap is written
 * down rather than discovered later: `busy: false, error: null` is either "idle" or "waiting for you", and no
 * amount of reading those two fields apart will tell them apart.
 */
export function fromTabAccess(fields: TabAccessFields): { state: AgentState; lossy: string[] } {
  if (fields.ownership === 'user') return { state: 'taken-over', lossy: [] }
  if (fields.error !== null) return { state: 'error', lossy: [] }
  if (fields.busy) return { state: 'running', lossy: [] }
  return {
    state: 'idle',
    lossy: ['idle and awaiting-input both read as busy:false with no error, so this cannot report a pending question']
  }
}
