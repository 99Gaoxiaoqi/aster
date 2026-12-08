/**
 * The run card's state machine.
 *
 * A skill with inputs cannot run until someone fills them, so the composer needs a small form whose
 * life is longer than the send: it collects, then shows whether the run is going and what it produced.
 * Keeping that in a reducer apart from the component is what makes the orderings testable - a snapshot
 * of "idle" arriving before the prompt has started a run must not settle the card as finished, and a
 * stop requested mid-run must end at `cancelled`, not at `done`.
 *
 * The card is deliberately single-use. Running the same skill again opens a card again; nothing here
 * keeps history, because the transcript already does.
 */
import type { AgentMessage, AgentRunStatus, SkillStopReason } from './types'
import type { SkillInputSpec } from './skill-file'

export type SkillRunPhase = 'collecting' | 'running' | 'cancelling' | 'done' | 'failed' | 'cancelled'

export interface SkillRunState {
  skill: string
  description: string
  inputs: readonly SkillInputSpec[]
  values: Record<string, string>
  phase: SkillRunPhase
  /** How long the transcript was when the prompt was accepted; the result is read after this. */
  startIndex: number
  /** The agent was seen running. An idle snapshot before this is the old run, not this one. */
  sawRunning: boolean
  /**
   * Why this run was stopped, when it was stopped by something other than Stop. Captured at the one
   * transition into `cancelled` from the agent's `runStopReason`, so the sentence on the card is the
   * reason that ended *this* run and cannot change afterwards when the next run clears the agent's field.
   */
  stopReason: SkillStopReason | null
  result: string
  error: string
}

export interface SkillForRun {
  name: string
  description?: string
  inputs?: readonly SkillInputSpec[]
}

/**
 * A fresh card, with every field at its default.
 *
 * `seed` carries values from the composer or from an address-bar offer; a default fills the rest. Both
 * are only starting points - the person can change them before the run starts.
 */
export const openSkillRun = (skill: SkillForRun, seed: Record<string, string> = {}): SkillRunState => {
  const inputs = skill.inputs ?? []
  const values: Record<string, string> = {}
  for (const input of inputs) values[input.name] = seed[input.name] ?? input.default ?? ''
  return {
    skill: skill.name,
    description: skill.description ?? '',
    inputs: [...inputs],
    values,
    phase: 'collecting',
    startIndex: 0,
    sawRunning: false,
    stopReason: null,
    result: '',
    error: ''
  }
}

/** The required fields that are still blank, by their key: what keeps Run disabled. */
export const missingRequiredInputs = (
  inputs: readonly SkillInputSpec[],
  values: Record<string, string>
): string[] =>
  inputs
    .filter((input) => input.required === true && (values[input.name] ?? '').trim() === '')
    .map((input) => input.name)

/** The filled fields as `label: value`, for the prompt's input block. Blank fields are left out. */
export const skillInputPairs = (
  inputs: readonly SkillInputSpec[],
  values: Record<string, string>
): Array<{ name: string; value: string }> =>
  inputs.flatMap((input) => {
    const value = (values[input.name] ?? '').trim()
    return value === '' ? [] : [{ name: input.label ?? input.name, value }]
  })

export type SkillRunEvent =
  /** One field changed while collecting. */
  | { type: 'value'; name: string; value: string }
  /** The prompt was accepted; the run begins after `startIndex` transcript entries. */
  | { type: 'start'; startIndex: number }
  /** The agent reported it is running. */
  | { type: 'running' }
  /** The agent went idle after having run: `result` is the reply, or empty when there was none. */
  | { type: 'settled'; result: string }
  | { type: 'failed'; error: string }
  /** Stop was pressed during the run; waits for the agent to go idle. */
  | { type: 'cancel' }
  /** The agent is idle after a stop (or after it had already stopped), with the reason when one is known. */
  | { type: 'stopped'; reason?: SkillStopReason | undefined }

/**
 * Every transition, with the guard that makes it true.
 *
 * Events that do not apply to the current phase return the state untouched rather than throwing: the
 * UI fires them from pushes and promises that can arrive in any order, and an out-of-order event is a
 * slower network, not a bug to fail on.
 */
export const reduceSkillRun = (state: SkillRunState, event: SkillRunEvent): SkillRunState => {
  switch (event.type) {
    case 'value':
      if (state.phase !== 'collecting' || !state.inputs.some((input) => input.name === event.name)) return state
      return { ...state, values: { ...state.values, [event.name]: event.value } }
    case 'start':
      if (state.phase !== 'collecting' || missingRequiredInputs(state.inputs, state.values).length > 0) return state
      return { ...state, phase: 'running', startIndex: event.startIndex, sawRunning: false, result: '', error: '', stopReason: null }
    case 'running':
      if (state.phase !== 'running' || state.sawRunning) return state
      return { ...state, sawRunning: true }
    case 'settled':
      // Without having seen the run, an idle snapshot is the previous run's state and says nothing.
      if (state.phase !== 'running' || !state.sawRunning) return state
      return { ...state, phase: 'done', result: event.result }
    case 'failed':
      if (state.phase !== 'collecting' && state.phase !== 'running' && state.phase !== 'cancelling') return state
      return { ...state, phase: 'failed', error: event.error }
    case 'cancel':
      if (state.phase !== 'running') return state
      return { ...state, phase: 'cancelling' }
    case 'stopped':
      if (state.phase !== 'cancelling' && state.phase !== 'running') return state
      return { ...state, phase: 'cancelled', stopReason: event.reason ?? null }
  }
}

/** Phases in which the card is still the thing on screen doing something. */
export const runInFlight = (phase: SkillRunPhase): boolean => phase === 'running' || phase === 'cancelling'

/**
 * How a run ended, decided from the transcript and the agent snapshot rather than from an event order.
 *
 * The card used to decide this inside an effect, which made the answer depend on which push arrived first.
 * A deletion that stopped a run with nothing in flight produced two pushes - idle first, the reason second -
 * and the card settled on the first one: it announced "done" for a run that had been interrupted, and
 * showed the half-written text as its result. The order is not the fact; the transcript is.
 *
 * A reply from a model round always carries text (`run` only appends one when the content is not blank), so
 * a blank one is not a final answer. Only the last message can be that answer: a round that asked for tools
 * is followed by its tool messages, and the completing round appends nothing after itself.
 */
export type RunEnd =
  | { kind: 'settled'; text: string }
  | { kind: 'stopped'; reason: SkillStopReason | undefined }
  | { kind: 'failed'; error: string }
  | { kind: 'wait' }

export interface RunEndAgent {
  status: AgentRunStatus
  error?: string | undefined
  runStopReason?: SkillStopReason | undefined
  messages: readonly AgentMessage[]
}

export const runEnd = (
  run: Pick<SkillRunState, 'phase' | 'sawRunning' | 'startIndex'>,
  agent: RunEndAgent
): RunEnd => {
  if (run.phase !== 'running' && run.phase !== 'cancelling') return { kind: 'wait' }
  // Still going: nothing about the end is known yet, whatever the transcript already holds.
  // Only `running` counts, the same way `stop()` sees it - `starting` is never written today, so waiting on it
  // would only matter on the day a run really starts there, and then the card should wait, not guess.
  if (agent.status === 'running') return { kind: 'wait' }
  const tail = agent.messages.slice(run.startIndex)
  const last = tail[tail.length - 1]
  const reply =
    last !== undefined && last.role === 'assistant' && last.kind === undefined && last.status === 'done' && last.text !== ''
      ? last
      : undefined
  // A finished answer is a finished run, even if a stop was requested a moment before the reply landed:
  // rewriting a completed run as "stopped because its skill was deleted" would swallow its result.
  if (reply !== undefined) return { kind: 'settled', text: reply.text }
  // Stop was pressed and the run is no longer running. The reason is absent for a stop by the person.
  if (run.phase === 'cancelling') return { kind: 'stopped', reason: agent.runStopReason }
  // Nobody pressed Stop, and the run ended: its skill was deleted underneath it. The card has to have seen
  // *its own* run for the reason to be about it - the field holds the last run's reason until a new run starts,
  // so a card that never saw running would otherwise be ended by a previous run's ending (#13).
  if (run.sawRunning && agent.runStopReason !== undefined) return { kind: 'stopped', reason: agent.runStopReason }
  // Something in this run was marked stopped and no reason came with it: the ending is being recorded, and
  // the reason travels with it. Answering "settled" here is the A/D defect - an interrupted run announced as
  // finished, showing whatever text had been written so far as its result.
  if (tail.some((message) => message.status === 'stopped')) return { kind: 'wait' }
  // An idle snapshot that arrived before the card ever saw the run start belongs to the previous run.
  if (!run.sawRunning) return { kind: 'wait' }
  // A run that was seen running and then failed, with nothing said: this used to end as a finished run with
  // no result, so the card announced "done" about a run that had gone wrong. Its error is the agent's, not a
  // sentence of the card's: the panel's head and the card then say the same thing about the same failure.
  if (agent.status === 'error') return { kind: 'failed', error: agent.error ?? '' }
  return { kind: 'settled', text: '' }
}
