/**
 * What the record control shows, kept out of the component so it can be exercised without a window.
 *
 * The states are deliberately three, not two: recording, then a review step before anything is
 * written to the skills folder. A recording that saves itself the moment it stops produces a file
 * nobody chose a name for, and the person only finds out by opening the folder.
 *
 * ## Why the key list lives here
 *
 * The catalogue gate only sees literal `t('…')` calls. This module hands keys back as values, which
 * that gate is blind to by design, so a typo here would surface as `⟦missing:…⟧` on screen with every
 * test green. `SKILL_KEYS` is the enumerated set, and a test walks it against both catalogues - the
 * same shape as the main process's `AWAITING_WIRING`: make the obligation a list something can count.
 */

export type RecordingStatus = 'idle' | 'recording' | 'review' | 'saving'

export interface RecordingState {
  status: RecordingStatus
  /** How many steps have arrived so far; only meaningful while recording or in review. */
  count: number
}

export const IDLE: RecordingState = { status: 'idle', count: 0 }

/**
 * Reads the main process's `aster:event { app: 'skill', … }` payload.
 *
 * Returns null for anything else, so a malformed or unrelated event cannot put the panel into a
 * state that claims a recording is running: the count is the only thing the UI trusts, and a NaN or
 * a missing field would render as "recording 0 steps" while nothing is being recorded.
 */
export const parseSkillEvent = (payload: unknown): { recording: boolean; count: number } | null => {
  if (typeof payload !== 'object' || payload === null) return null
  const source = payload as Record<string, unknown>
  if (source.app !== 'skill') return null
  if (typeof source.recording !== 'boolean') return null
  const count = typeof source.count === 'number' && Number.isFinite(source.count) ? source.count : 0
  return { recording: source.recording, count: Math.max(0, Math.floor(count)) }
}

/** Folds an event into the state. An event that says "not recording" never lands in review. */
export const applySkillEvent = (state: RecordingState, payload: unknown): RecordingState => {
  const event = parseSkillEvent(payload)
  if (!event) return state
  if (event.recording) return { status: 'recording', count: event.count }
  if (state.status === 'recording') return { status: 'review', count: event.count }
  return state
}

/** The button that is offered in each state, and the label that explains it. */
export const controlsFor = (state: RecordingState): {
  primary: { key: string; op: 'start' | 'stop' }
  secondary: { key: string; op: 'cancel' } | null
  status: { key: string; params?: Record<string, string | number> }
} => {
  if (state.status === 'recording') {
    return {
      primary: { key: 'skill.stop', op: 'stop' },
      secondary: { key: 'skill.cancel', op: 'cancel' },
      status: { key: 'skill.recording', params: { count: state.count } }
    }
  }
  if (state.status === 'review') {
    return {
      primary: { key: 'skill.save', op: 'start' },
      secondary: { key: 'skill.cancel', op: 'cancel' },
      status: { key: 'skill.review', params: { count: state.count } }
    }
  }
  if (state.status === 'saving') {
    return {
      primary: { key: 'skill.saving', op: 'stop' },
      secondary: null,
      status: { key: 'skill.saving' }
    }
  }
  return {
    primary: { key: 'skill.start', op: 'start' },
    secondary: null,
    status: { key: 'skill.idle' }
  }
}

/**
 * Whether there is anything to save.
 *
 * A recording of zero steps is not a skill: saving it writes a Markdown file whose replay block is an
 * empty sequence, which looks like a working skill in the list and does nothing when used.
 */
export const canSave = (state: RecordingState): boolean => state.status === 'review' && state.count > 0

/**
 * Why the save button cannot be pressed, or null when it can.
 *
 * A disabled button and a press that does nothing look the same from the outside, so the reason is a
 * value rather than a branch inside the component: this way a test can assert the sentence that
 * reaches the person, instead of someone having once seen it on screen. The order matters - a
 * recording with no steps is refused for that reason even when the name is also empty, because the
 * name is the thing the person can fix and the missing steps are the thing they cannot.
 */
export const saveBlocker = (state: RecordingState, name: string): 'skill.nothingToSave' | 'skill.nameRequired' | null => {
  if (!canSave(state)) return 'skill.nothingToSave'
  if (name.trim() === '') return 'skill.nameRequired'
  return null
}

/** Every catalogue key this module can produce. A test walks it against both catalogues. */
export const SKILL_KEYS = [
  'skill.section',
  'skill.start',
  'skill.stop',
  'skill.cancel',
  'skill.save',
  'skill.saving',
  'skill.saved',
  'skill.idle',
  'skill.recording',
  'skill.review',
  'skill.empty',
  'skill.failed',
  'skill.namePrompt',
  'skill.nothingToSave',
  'skill.nameRequired'
] as const

/**
 * The Markdown a saved skill is written as.
 *
 * `src/main/skill-recorder.ts` owns this format, and this is a second implementation of it - which
 * normally ends with the two drifting. It exists because a renderer file may not import from
 * `src/main` (tsconfig.web.json), and the save goes through the renderer's `skills.save`.
 *
 * What keeps them together is a test, not a comment: it records steps with the main process's own
 * `recordStep`, renders once with `renderSkill` and once here, and asserts **both files parse back to
 * the same steps** with main's `parseSkill`. The human half of the page is allowed to word a step
 * differently; the replay block is not, because that is the half that runs.
 */
export const renderSteps = (name: string, steps: readonly unknown[]): string => {
  const title = name.trim()
  // The same refusal the main process makes, in the other renderer: two renderers is one too many, and
  // the empty one is exactly how a recording whose steps never reached this component was saved as a
  // skill that replays nothing.
  if (steps.length === 0) throw new Error('A recording with no steps would do nothing when run.')
  return [
    `# ${title}`,
    '',
    '<!-- Recorded by Aster. Steps describe what the person did, never what the page said. -->',
    '',
    '## Steps',
    '',
    ...steps.map((step, index) => `${index + 1}. ${summarize(step)}`),
    '',
    '## Replay',
    '',
    '```json',
    JSON.stringify(steps, null, 2),
    '```',
    ''
  ].join('\n')
}

/** One line per step for the readable half. Never used to decide anything. */
const summarize = (step: unknown): string => {
  if (typeof step !== 'object' || step === null) return '?'
  const source = step as Record<string, unknown>
  const action = typeof source.action === 'string' ? source.action : '?'
  const target = typeof source.target === 'object' && source.target !== null ? (source.target as Record<string, unknown>) : {}
  const where = typeof target.label === 'string'
    ? `"${target.label}"`
    : typeof target.name === 'string'
      ? `${String(target.tag)}[name=${target.name}]`
      : typeof target.id === 'string'
        ? `#${target.id}`
        : String(target.tag ?? '?')
  if (action === 'go') return `go ${String(source.url ?? '')}`
  if (action === 'fill') return `fill ${where}`
  if (action === 'select') return `select ${where}`
  if (action === 'check') return `${source.checked === true ? 'check' : 'uncheck'} ${where}`
  return `${action} ${where}`
}