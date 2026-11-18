/**
 * Noticing that one page is eating the processor, without turning that into a decision to kill it.
 *
 * Two properties make the difference between a useful hint and a nuisance:
 *
 *   A single busy sample is not a problem. Starting a video, compiling a wasm bundle, or laying out a huge table
 *   all spike for a moment. The alarm needs the load to *persist*, which is why every tab carries a `since`
 *   timestamp rather than a boolean.
 *
 *   One alarm per episode. A page that stays at 100% for ten minutes must produce one notice, not six hundred. It
 *   re-arms when the load drops, so a second episode is a second notice.
 *
 * What this module does not do is end the page. Linux and Windows both have memory handlers that already kill, and
 * a CPU hint is a hint: the person decides. The `alarming` list is a reason to show something, not a licence to act.
 */

export interface CpuSample {
  /** The tab or view id this measurement belongs to. */
  readonly id: string
  /** Percentage of one core, as Electron reports it. Can exceed 100 on a multi-threaded page. */
  readonly cpuPercent: number
  /** Epoch milliseconds when the sample was taken. */
  readonly at: number
}

export interface CpuThresholds {
  /** Sustained load at or above this is a problem. */
  readonly percent: number
  /** How long it must stay there before the first notice. */
  readonly sustainedMs: number
  /** How long below the threshold before the tab is considered recovered. */
  readonly clearMs: number
}

export const DEFAULT_CPU_THRESHOLDS: CpuThresholds = {
  percent: 90,
  sustainedMs: 15_000,
  clearMs: 5_000
}

interface TabState {
  /** When this tab first crossed the threshold in the current episode, or null when it is calm. */
  readonly hotSince: number | null
  /** When it first dropped below the threshold after being hot, or null when it has not. */
  readonly calmSince: number | null
  /** Whether a notice has already been raised for the current episode. */
  readonly notified: boolean
}

export interface CpuState {
  readonly tabs: Readonly<Record<string, TabState>>
}

export interface CpuEvaluation {
  readonly state: CpuState
  /** Tabs that have just crossed `sustainedMs` and have not been announced yet. Show these. */
  readonly alarming: readonly string[]
  /** Tabs that were hot and are now calm for `clearMs`. Dismiss the notice for these. */
  readonly recovered: readonly string[]
}

export const emptyCpuState: CpuState = { tabs: {} }

const CALM: TabState = { hotSince: null, calmSince: null, notified: false }

/**
 * Fold one sample into the state.
 *
 * The returned state is a new object; the input is not touched. That is what lets the caller keep the previous
 * state for comparison without copying it first, and it is why nothing here needs a timer.
 */
export const evaluateCpu = (
  state: CpuState,
  sample: CpuSample,
  thresholds: CpuThresholds = DEFAULT_CPU_THRESHOLDS
): CpuEvaluation => {
  const previous = state.tabs[sample.id] ?? CALM
  const alarming: string[] = []
  const recovered: string[] = []
  let next: TabState

  if (sample.cpuPercent >= thresholds.percent) {
    // Hot. If this is the first hot sample of the episode, start the clock; if it has been hot long enough and
    // nobody has said anything yet, say something once.
    const hotSince = previous.hotSince ?? sample.at
    const sustained = sample.at - hotSince >= thresholds.sustainedMs
    const notified = previous.notified || (sustained && !previous.notified)
    if (sustained && !previous.notified) alarming.push(sample.id)
    next = { hotSince, calmSince: null, notified }
  } else {
    // Calm. A tab that was never hot stays calm; one that was hot starts the recovery clock, which exists so a
    // page that bounces around the threshold does not flicker a notice on and off.
    const wasHot = previous.hotSince !== null
    const calmSince = wasHot ? (previous.calmSince ?? sample.at) : null
    const isRecovered = wasHot && calmSince !== null && sample.at - calmSince >= thresholds.clearMs
    if (isRecovered) recovered.push(sample.id)
    next = isRecovered ? CALM : { hotSince: wasHot ? previous.hotSince : null, calmSince, notified: isRecovered ? false : previous.notified }
  }

  return {
    state: { tabs: { ...state.tabs, [sample.id]: next } },
    alarming,
    recovered
  }
}

/** Forget a tab that no longer exists, so a closed tab cannot come back as a stale alarm. */
export const forgetCpuTab = (state: CpuState, id: string): CpuState => {
  if (!(id in state.tabs)) return state
  const tabs = { ...state.tabs }
  delete tabs[id]
  return { tabs }
}

/** The text a notice should carry: which tabs, and how long they have been hot for. */
export const describeCpuAlarm = (ids: readonly string[], state: CpuState, now: number): string => {
  const parts = ids.map((id) => {
    const hotSince = state.tabs[id]?.hotSince ?? now
    const seconds = Math.max(0, Math.round((now - hotSince) / 1000))
    return `${id} (${seconds}s)`
  })
  return parts.join(', ')
}
