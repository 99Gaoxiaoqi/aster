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
import type { SkillStopReason } from './types'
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
