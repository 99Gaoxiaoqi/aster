/**
 * The metadata a skill file may carry above its instructions.
 *
 * Skills are one Markdown file per skill, and until now the file was instructions only. The market needs
 * four facts the instructions cannot hold safely: which site the skill belongs to, which version the
 * publisher calls it, where it came from, and the icon that travels with it. Those go in the standard
 * frontmatter block at the top of the file, so a skill copied out of Aster still opens as one file.
 *
 * Deliberately not a YAML library: the values here are strings, string lists and one small object list,
 * and a dependency whose whole job is to parse what we ourselves wrote is a dependency that can disagree
 * with its writer. The parser accepts the two shapes the serializer emits, plus what a person is likely
 * to type by hand; anything else is ignored rather than guessed at.
 */

/** The shapes the run card knows how to draw. An unknown one is read as `text`. */
export const SKILL_INPUT_TYPES = ['text', 'multiline', 'number', 'url'] as const

export type SkillInputType = (typeof SKILL_INPUT_TYPES)[number]

/**
 * One field a skill needs before it can run.
 *
 * `name` is both the label a person sees and the key the agent receives, so a field cannot be renamed
 * without changing what the instructions refer to. `label` overrides only the display name.
 */
export interface SkillInputSpec {
  /** The key the agent receives; also the display name when `label` is absent. */
  name: string
  label?: string
  /** One sentence under the field, for what the key alone does not say. */
  description?: string
  /** How the run card draws the field. Absent means `text`, so files written before this existed still work. */
  type?: SkillInputType
  placeholder?: string
  /** A value the form starts with; shown as the suggestion when the skill is opened. */
  example?: string
  /** The value the run card starts with; unlike `example` it is sent unless the person changes it. */
  default?: string
  required?: boolean
}

/**
 * When a skill runs itself, on the person's own clock.
 *
 * Two shapes only, because they are the two a person says out loud ("every day", "every workday"); a
 * skill that needs anything finer is a scheduled task, not a skill's own habit. The time travels in the
 * file with the skill so copying the folder keeps the habit.
 */
export interface SkillSchedule {
  freq: 'daily' | 'weekdays'
  hour: number
  minute: number
}

export interface SkillMeta {
  name?: string
  description?: string
  version?: string
  /** Where the skill came from: a market entry's page, or empty for one written locally. */
  source?: string
  /** Hosts this skill is about (`github.com`, `www.example.com/cart` normalised to a host). */
  sites: string[]
  /** A small data URL; kept in the file so copying the .md keeps the skill's picture. */
  icon?: string
  inputs: SkillInputSpec[]
  /** A habit, when the skill has one. Absent for a skill run by hand only. */
  schedule?: SkillSchedule
}

export interface ParsedSkillFile {
  meta: SkillMeta
  body: string
}

const EMPTY_META: SkillMeta = { sites: [], inputs: [] }

/** UTF-8 length without Buffer: this module is imported by the renderer as well as main. */
export const skillBytes = (text: string): number => new TextEncoder().encode(text).length

/** A data URL we are willing to put in an `<img>`. SVG is allowed; it runs no script when loaded as an image. */
export const isSkillIcon = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(value) &&
  skillBytes(value) <= 64 * 1024

/** A host as skills name it: lower case, no credentials, no `www.`, no path. */
export const normaliseSite = (raw: string): string => {
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === '') return ''
  try {
    const url = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
    return url.hostname.replace(/^www\./, '')
  } catch {
    return trimmed
      .replace(/^[a-z]+:\/\//, '')
      .replace(/^www\./, '')
      .split(/[/?#]/)[0] ?? ''
  }
}

/** Whether a skill about `site` covers a page on `host`: the same host, or a subdomain of it. */
export const coversHost = (site: string, host: string): boolean => {
  const left = normaliseSite(site)
  const right = normaliseSite(host)
  if (left === '' || right === '') return false
  return right === left || right.endsWith(`.${left}`)
}

const unquote = (value: string): string => {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed[trimmed.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      const inner = trimmed.slice(1, -1)
      // Only the escapes the serializer writes; a backslash before anything else is kept as-is.
      return inner.replace(/\\(["'\\n])/g, (_whole, char: string) => (char === 'n' ? '\n' : char))
    }
  }
  return trimmed
}

const quote = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`

/** A JSON array as one frontmatter line; the parser reads it back with `JSON.parse`. */
const listLine = (key: string, values: readonly unknown[]): string => `${key}: ${JSON.stringify(values)}`

const readList = (value: string): unknown[] | null => {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

const readInputs = (value: string): SkillInputSpec[] => {
  const list = readList(value)
  if (list === null) return []
  const inputs: SkillInputSpec[] = []
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    if (name === '' || inputs.some((input) => input.name === name)) continue
    const type =
      typeof record.type === 'string' && (SKILL_INPUT_TYPES as readonly string[]).includes(record.type)
        ? (record.type as SkillInputType)
        : undefined
    inputs.push({
      name,
      ...(typeof record.label === 'string' && record.label !== '' ? { label: record.label } : {}),
      ...(typeof record.description === 'string' && record.description !== '' ? { description: record.description } : {}),
      ...(type === undefined ? {} : { type }),
      ...(typeof record.placeholder === 'string' ? { placeholder: record.placeholder } : {}),
      ...(typeof record.example === 'string' ? { example: record.example } : {}),
      ...(typeof record.default === 'string' ? { default: record.default } : {}),
      ...(record.required === true ? { required: true } : {})
    })
  }
  return inputs
}

const readSites = (value: string): string[] => {
  const list = readList(value)
  const raw = list === null ? value.split(',') : list
  const sites: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const site = normaliseSite(entry)
    if (site !== '' && !sites.includes(site)) sites.push(site)
  }
  return sites
}

/**
 * A schedule as the serializer writes it: `{"freq":"daily","hour":9,"minute":0}`.
 *
 * Anything that is not one of the two shapes is dropped whole rather than guessed at: half a habit is
 * worse than none, because it would fire at a time nobody chose.
 */
const readSchedule = (value: string): SkillSchedule | undefined => {
  if (!value.startsWith('{')) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  const freq = record.freq === 'weekdays' ? 'weekdays' : record.freq === 'daily' ? 'daily' : null
  const hour = record.hour
  const minute = record.minute
  if (freq === null) return undefined
  if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23) return undefined
  if (typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0 || minute > 59) return undefined
  return { freq, hour, minute }
}

/**
 * Splits a skill file into frontmatter and body.
 *
 * The body starts after the closing `---` and the one blank line a Markdown writer puts there. A file
 * with no frontmatter is all body, with empty metadata: that is what every existing Aster skill is.
 */
export const parseSkillFile = (markdown: string): ParsedSkillFile => {
  const text = markdown.replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (match === null) return { meta: { ...EMPTY_META }, body: text }

  const meta: SkillMeta = { ...EMPTY_META, sites: [], inputs: [] }
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const separator = trimmed.indexOf(':')
    if (separator <= 0) continue
    const key = trimmed.slice(0, separator).trim().toLowerCase()
    const value = trimmed.slice(separator + 1).trim()
    if (key === 'name') meta.name = unquote(value)
    else if (key === 'description') meta.description = unquote(value)
    else if (key === 'version') meta.version = unquote(value)
    else if (key === 'source') meta.source = unquote(value)
    else if (key === 'sites') meta.sites = readSites(value)
    else if (key === 'icon' && isSkillIcon(value)) meta.icon = value
    else if (key === 'inputs') meta.inputs = readInputs(value)
    else if (key === 'schedule') {
      const schedule = readSchedule(value)
      if (schedule !== undefined) meta.schedule = schedule
    }
  }
  return { meta, body: text.slice(match[0].length).replace(/^\r?\n/, '') }
}

/** Writes a skill file: the metadata the market needs, then the instructions unchanged. */
export const renderSkillFile = (meta: SkillMeta, body: string): string => {
  const lines: string[] = ['---']
  if (meta.name !== undefined && meta.name.trim() !== '') lines.push(`name: ${quote(meta.name.trim())}`)
  if (meta.description !== undefined && meta.description.trim() !== '') {
    lines.push(`description: ${quote(meta.description.trim().replace(/\s+/g, ' '))}`)
  }
  if (meta.version !== undefined && meta.version.trim() !== '') lines.push(`version: ${quote(meta.version.trim())}`)
  if (meta.source !== undefined && meta.source.trim() !== '') lines.push(`source: ${quote(meta.source.trim())}`)
  const sites = meta.sites.map(normaliseSite).filter((site) => site !== '')
  if (sites.length > 0) lines.push(listLine('sites', [...new Set(sites)]))
  if (meta.icon !== undefined && isSkillIcon(meta.icon)) lines.push(`icon: ${meta.icon}`)
  if (meta.inputs.length > 0) lines.push(listLine('inputs', meta.inputs))
  if (meta.schedule !== undefined) lines.push(`schedule: ${JSON.stringify(meta.schedule)}`)
  lines.push('---', '')
  const trimmedBody = body.replace(/^\s*\r?\n/, '')
  // The file-level twin of this rule is `skillFileText` in `src/main/skill-path.ts`. That is the only other
  // place it is written, and the place to fold into if it ever needs one home; this one stays because it
  // completes a body rather than a whole file and must not import from `main/` into `shared/`.
  return `${lines.join('\n')}${trimmedBody.endsWith('\n') ? trimmedBody : `${trimmedBody}\n`}`
}

/** The one-line summary a list row shows, when the frontmatter has one and the prologue does not. */
export const skillDescription = (markdown: string): string => {
  const { meta, body } = parseSkillFile(markdown)
  if (meta.description !== undefined && meta.description.trim() !== '') return meta.description
  const line = body
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry !== '' && !entry.startsWith('#') && !entry.startsWith('```'))
  return line?.replace(/^[-*+]\s+/, '').replace(/[*_`]/g, '').slice(0, 160) ?? ''
}

/** The skill's instructions with frontmatter removed: what the agent is meant to read. */
export const skillBody = (markdown: string): string => parseSkillFile(markdown).body
