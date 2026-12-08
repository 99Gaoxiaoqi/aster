/**
 * Turning a recording into a skill.
 *
 * A skill in this app is one Markdown file (see `skills-store.ts`), so a recorded skill is Markdown
 * with two layers: a numbered list a person can read, and one fenced JSON block that replays
 * exactly. Keeping the machine layer inside the same file means the catalogue needs no second
 * format and no second list of files to keep in sync.
 *
 * ## What a step is allowed to remember
 *
 * A step records *what the person did*, never *what the page said*. That line is held by
 * structure, not by discipline: `recordStep` copies a fixed set of target fields and drops
 * everything else, so a caller handing over a whole driver event - with page text, page HTML, a
 * title, whatever else the driver attached - cannot leak any of it into a file that then gets
 * listed, read and shared. A skill is portable on purpose; the body of a page is not ours to carry
 * around.
 *
 * The fields that do survive are the ones needed to find the element again: tag, id, name, role and
 * the element's own accessible name. That name is text, but it belongs to the control being
 * operated rather than to the document around it, and without it a button with no id is
 * unreachable.
 *
 * ## Secrets
 *
 * A value typed into a password field is the one case where "what the person did" must not be
 * written down. It is stored as `SECRET_PLACEHOLDER`: the step still says where to type and that
 * something was typed, which is what a replay needs from the person - not from a file that gets
 * copied to another machine.
 */

/**
 * Recorded in place of a value typed into a password field.
 *
 * Chosen so a replay that meets it knows to ask, and so nobody mistakes it for a literal password:
 * a placeholder that looks like a plausible password (`***`) gets typed as one.
 */
export const SECRET_PLACEHOLDER = '[[secret]]'

/** The actions a recording can hold. Anything else is refused rather than guessed at. */
export const ACTIONS = ['go', 'click', 'fill', 'select', 'check', 'enter', 'submit'] as const
export type Action = (typeof ACTIONS)[number]

/**
 * How to find the element the person acted on.
 *
 * Every field is an attribute of that element. There is deliberately no field for surrounding
 * text, an ancestor chain, or a CSS selector built from the document: those make a skill depend on
 * the page's markup and drift the first time the site is restyled.
 */
export interface StepTarget {
  tag: string
  id?: string
  name?: string
  role?: string
  label?: string
}

export type RecordedStep =
  | { action: 'go'; url: string }
  | { action: 'click' | 'enter' | 'submit'; target: StepTarget }
  | { action: 'fill'; target: StepTarget; value: string }
  | { action: 'select'; target: StepTarget; option: string }
  | { action: 'check'; target: StepTarget; checked: boolean }

/** A step as a driver hands it over: known fields plus, in practice, several we must ignore. */
export interface RawStep {
  action: string
  url?: unknown
  target?: unknown
  value?: unknown
  option?: unknown
  checked?: unknown
  [extra: string]: unknown
}

/**
 * The part of a URL worth keeping: where it points, without credentials.
 *
 * `URL.origin` cannot contain `user:pass@`, so re-assembling from it drops credentials by
 * construction rather than by a pattern that has to anticipate them. Query and fragment are kept
 * because a recorded step is meant to be replayed - `?q=aster` is part of what the person did -
 * which is why this is not `activity-log.ts`'s `scrubUrl`: that one drops both on purpose, because
 * an activity entry only needs the shape of a visit.
 */
export const sanitizeUrl = (raw: string): string => {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return ''
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
  return `${parsed.origin}${parsed.pathname}${parsed.search}${parsed.hash}`
}

const isFilledString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== ''

/**
 * Copies only the identifying fields of a target.
 *
 * An unknown shape is an error rather than an empty target: a target with no tag cannot be found
 * again, so storing one would produce a skill that looks complete and cannot replay.
 */
export const readTarget = (raw: unknown): StepTarget => {
  if (typeof raw !== 'object' || raw === null) throw new Error('A step needs a target object.')
  const source = raw as Record<string, unknown>
  if (!isFilledString(source.tag)) throw new Error('A step target needs a tag.')
  const target: StepTarget = { tag: source.tag.trim().toLowerCase() }
  for (const field of ['id', 'name', 'role', 'label'] as const) {
    const value = source[field]
    if (isFilledString(value)) target[field] = value.trim()
  }
  return target
}

/**
 * Turns one driver event into one step, dropping everything that is not part of the action.
 *
 * Throws on an action it does not know: silently skipping it would record a skill that quietly
 * does less than the person did, and the missing step is invisible in the finished file.
 */
export const recordStep = (raw: RawStep): RecordedStep => {
  const action = typeof raw.action === 'string' ? raw.action.trim().toLowerCase() : ''
  if (!(ACTIONS as readonly string[]).includes(action)) {
    throw new Error(`Unknown action "${String(raw.action)}" - a recorded skill cannot skip a step.`)
  }

  if (action === 'go') {
    const url = typeof raw.url === 'string' ? sanitizeUrl(raw.url) : ''
    if (!url) throw new Error('A "go" step needs an http(s) url.')
    return { action: 'go', url }
  }

  const target = readTarget(raw.target)
  const secret = typeof raw.target === 'object' && raw.target !== null
    && (raw.target as Record<string, unknown>).secret === true

  if (action === 'click' || action === 'enter' || action === 'submit') return { action, target }

  if (action === 'fill') {
    if (typeof raw.value !== 'string') throw new Error('A "fill" step needs a string value.')
    return { action, target, value: secret ? SECRET_PLACEHOLDER : raw.value }
  }

  if (action === 'select') {
    if (!isFilledString(raw.option)) throw new Error('A "select" step needs an option.')
    return { action, target, option: raw.option }
  }

  if (typeof raw.checked !== 'boolean') throw new Error('A "check" step needs a boolean checked.')
  return { action: 'check', target, checked: raw.checked }
}

/** Records many steps, keeping the order the driver reported. */
export const recordSteps = (raw: readonly RawStep[]): RecordedStep[] => raw.map(recordStep)

/** How a target reads in the human half of the file: `button "Save"`, `input#email`. */
const describeTarget = (target: StepTarget): string => {
  const identity = target.label ?? target.name ?? target.id ?? target.role
  const tag = identity ? `${target.tag} "${identity}"` : target.tag
  return target.id && target.label ? `${tag} (#${target.id})` : tag
}

const describeStep = (step: RecordedStep): string => {
  switch (step.action) {
    case 'go':
      return `Go to ${step.url}`
    case 'fill':
      return `Fill ${describeTarget(step.target)} with ${step.value === SECRET_PLACEHOLDER ? 'the password' : `"${step.value}"`}`
    case 'select':
      return `Select "${step.option}" in ${describeTarget(step.target)}`
    case 'check':
      return `${step.checked ? 'Check' : 'Uncheck'} ${describeTarget(step.target)}`
    case 'enter':
      return `Press Enter in ${describeTarget(step.target)}`
    case 'submit':
      return `Submit ${describeTarget(step.target)}`
    default:
      return `Click ${describeTarget(step.target)}`
  }
}

export interface SkillDraft {
  /** Skill name as it will appear in the catalogue; the store adds `.md`. */
  name: string
  steps: readonly RecordedStep[]
  /** One line about what the skill is for, written by whoever saved it. */
  summary?: string
}

/** The fence marker; kept here so writing and reading cannot disagree about it. */
const FENCE = '```json'

/**
 * Renders a draft as the Markdown the skills folder holds.
 *
 * Both halves are generated from the same array, so the list a person reads cannot describe a
 * different sequence from the one that replays.
 */
export const renderSkill = (draft: SkillDraft): string => {
  if (!draft.name.trim()) throw new Error('A skill needs a name.')
  if (draft.steps.length === 0) throw new Error('A skill with no steps would do nothing.')
  const lines: string[] = [`# ${draft.name.trim()}`, '']
  if (draft.summary && draft.summary.trim()) lines.push(draft.summary.trim(), '')
  lines.push(
    '<!-- Recorded by Aster. Steps describe what the person did, never what the page said. -->',
    '',
    '## Steps',
    ''
  )
  draft.steps.forEach((step, index) => lines.push(`${index + 1}. ${describeStep(step)}`))
  lines.push('', '## Replay', '', '```json', JSON.stringify(draft.steps, null, 2), '```', '')
  return lines.join('\n')
}

/**
 * How many steps a saved file's replay block holds, or `null` when it has none / cannot be read.
 *
 * The difference matters at the save door: a hand-written skill has no replay block and must be saved
 * as written, while a recorder-produced file with an empty one is a recording that lost its steps -
 * saving that produces a skill that runs and does nothing, and nobody finds out until it is run.
 */
export const recordedStepCount = (markdown: string): number | null => {
  const at = markdown.indexOf('## Replay')
  if (at === -1) return null
  const start = markdown.indexOf(FENCE, at)
  if (start === -1) return null
  const bodyStart = markdown.indexOf('\n', start)
  const end = bodyStart === -1 ? -1 : markdown.indexOf('```', bodyStart)
  if (bodyStart === -1 || end === -1) return null
  try {
    const parsed: unknown = JSON.parse(markdown.slice(bodyStart + 1, end))
    return Array.isArray(parsed) ? parsed.length : null
  } catch {
    return null
  }
}

/**
 * Reads the machine half back.
 *
 * Returns `null` rather than `[]` when the block is missing or unreadable: an empty step list means
 * "this skill does nothing", which is a different answer from "this file was not written by the
 * recorder", and a caller that conflates them would offer to replay nothing.
 */
export const parseSkill = (markdown: string): RecordedStep[] | null => {
  const start = markdown.indexOf(FENCE)
  if (start === -1) return null
  const bodyStart = markdown.indexOf('\n', start)
  const end = bodyStart === -1 ? -1 : markdown.indexOf('```', bodyStart)
  if (bodyStart === -1 || end === -1) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(markdown.slice(bodyStart + 1, end))
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null
  // Re-record rather than trust the file: a hand-edited block must produce the same guarantees as
  // a recorded one, and `recordStep` is where those guarantees live.
  try {
    return recordSteps(parsed as RawStep[])
  } catch {
    return null
  }
}
