/**
 * What a store file is allowed to contain, and what happens to the rest.
 *
 * ## Why this exists
 *
 * `readJsonFile` already refuses a file it cannot parse and keeps a copy before overwriting it. That
 * covers *broken* files. It does not cover a file that parses perfectly and is simply **not this
 * version's shape**: an unknown key survives a read, gets written back on the next save, and quietly
 * carries last version's assumption into this one. Nothing crashes, nothing is logged, and the value
 * is indistinguishable from one this build wrote.
 *
 * So a schema here is not a validator that rejects. It is a description that **repairs and reports**:
 * unknown keys are dropped, a value of the wrong type falls back to the field's default, and both are
 * returned as a list so the caller can say so out loud. A repair nobody can see is the same failure
 * as no repair at all - the point is that the next person can tell "this file was written by an older
 * build" from "this file is fine".
 *
 * ## Deliberately not JSON Schema / typebox
 *
 * No dependency: the shapes involved are flat, with one level of nesting, and a third-party validator
 * would still leave the "what do I do about it" question unanswered - which is the whole of this file.
 * The cost of the hand-written version is one `switch`, and it is covered by tests.
 */

export type FieldKind = 'boolean' | 'string' | 'integer' | 'number' | 'enum' | 'stringArray' | 'object' | 'custom'

export interface FieldSpec {
  kind: FieldKind
  /** What the field becomes when it is missing or unusable. Every field needs one, so repair always has a destination. */
  default: unknown
  /** For `enum`: the values this build understands. Anything else falls back to `default`. */
  values?: readonly string[]
  /** For `integer`/`number`: an inclusive range. Anything outside falls back to `default`. */
  min?: number
  max?: number
  /** For `object`: the shape of the nested value. Unknown keys inside it are dropped too. */
  nested?: Schema
  /**
   * For `custom`: the field's **own** rule function, which already knows how to repair itself.
   *
   * This exists so a schema never re-implements a rule that is already written and tested elsewhere:
   * `sanitizeAppearance` and `sanitizeProxy` own their bounds, and copying them here would create a
   * second copy that drifts - the exact failure mode this file is meant to end. The schema states
   * *which keys exist*; the function states *what their values may be*.
   *
   * Whether the value was repaired is decided by comparing input with output, so the function does not
   * have to report anything itself.
   */
  parse?: (raw: unknown) => unknown
  /**
   * For `custom`: keys this build has **retired** inside that block.
   *
   * A field that is deleted from the code is still sitting in every saved file, and the parser drops it -
   * which the report would otherwise call an unknown key, on every launch, forever, for every person who
   * ever saved settings. Naming the key here says "we wrote this, we stopped writing it, this is not a
   * finding": it disappears from the value and from the log. Without it, deleting a field is never
   * actually finished.
   */
  retired?: readonly string[]
  /**
   * For `stringArray`: how many entries to keep.
   * An over-long list is truncated rather than rejected; the entries that survive are still real.
   */
  limit?: number
}

export type Schema = Record<string, FieldSpec>

export interface Repair {
  /** Dotted path, so `provider.protocol` names the field inside the nested object. */
  key: string
  /** What was wrong, in one clause: `missing`, `wrong type (string)`, `not one of …`, `out of range`. */
  reason: string
}

export interface SchemaReport {
  /** Keys in the file that this build does not know. They were dropped. */
  unknown: string[]
  /** Fields that came back different from what the file said, with why. */
  repaired: Repair[]
  /** Fields the file did not mention at all. Normal for an older file; not a repair. */
  missing: string[]
}

export interface ParsedStore<T> {
  value: T
  report: SchemaReport
}

const describe = (value: unknown): string => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null

/** Structural equality, used only to decide whether a rule changed a value. */
const sameValue = (left: unknown, right: unknown): boolean => {
  if (left === right) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((entry, index) => sameValue(entry, right[index]))
  }
  if (typeof left !== 'object') return false
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameValue(a[key], b[key]))
}

/** A field is usable as-is when it matches its kind; everything else goes back to the default. */
const readField = (
  spec: FieldSpec,
  raw: unknown
): { ok: true; value: unknown; note?: string; droppedKeys?: string[]; filledKeys?: string[] } | { ok: false; reason: string } => {
  switch (spec.kind) {
    case 'boolean':
      return typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false, reason: `wrong type (${describe(raw)})` }

    case 'string':
      return typeof raw === 'string' ? { ok: true, value: raw } : { ok: false, reason: `wrong type (${describe(raw)})` }

    case 'integer':
      if (typeof raw !== 'number' || !Number.isInteger(raw)) return { ok: false, reason: `wrong type (${describe(raw)})` }
      if (spec.min !== undefined && raw < spec.min) return { ok: false, reason: `out of range (${raw} < ${spec.min})` }
      if (spec.max !== undefined && raw > spec.max) return { ok: false, reason: `out of range (${raw} > ${spec.max})` }
      return { ok: true, value: raw }

    case 'number':
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, reason: `wrong type (${describe(raw)})` }
      if (spec.min !== undefined && raw < spec.min) return { ok: false, reason: `out of range (${raw} < ${spec.min})` }
      if (spec.max !== undefined && raw > spec.max) return { ok: false, reason: `out of range (${raw} > ${spec.max})` }
      return { ok: true, value: raw }

    case 'enum':
      if (typeof raw !== 'string') return { ok: false, reason: `wrong type (${describe(raw)})` }
      if (spec.values !== undefined && !spec.values.includes(raw)) {
        return { ok: false, reason: `not one of ${spec.values.join('|')} (${raw})` }
      }
      return { ok: true, value: raw }

    case 'stringArray': {
      if (!Array.isArray(raw)) return { ok: false, reason: `wrong type (${describe(raw)})` }
      const kept = raw.filter((entry): entry is string => typeof entry === 'string')
      const limited = spec.limit === undefined ? kept : kept.slice(0, spec.limit)
      // Entries are kept one by one on purpose: dropping the whole list because one entry is a number
      // would throw away the user's other entries, which are perfectly readable. What was dropped is
      // reported, because a list that silently got shorter is a list the next person cannot explain.
      const dropped = raw.length - kept.length
      if (dropped > 0) return { ok: true, value: limited, note: `${dropped} unusable ${dropped === 1 ? 'entry' : 'entries'} dropped` }
      return { ok: true, value: limited }
    }

    case 'object':
      return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
        ? { ok: true, value: raw }
        : { ok: false, reason: `wrong type (${describe(raw)})` }

    case 'custom': {
      if (spec.parse === undefined) return { ok: false, reason: 'custom field with no rule' }
      const repaired = spec.parse(raw)
      const before = asRecord(raw)
      const after = asRecord(repaired)
      if (before === null || after === null) {
        // Not a shape with keys to compare - say what arrived instead of pretending to diff it.
        return sameValue(raw, repaired)
          ? { ok: true, value: repaired }
          : { ok: true, value: repaired, note: `repaired by the field's own rules (${describe(raw)})` }
      }
      // Keys, not strings: a rule that rebuilds an object returns its keys in whatever order it likes, so
      // "same value, different key order" is not a repair. Two things can differ here and they are not the
      // same fact:
      //   - a key the file had and the rule threw away: an unknown key of *this* build;
      //   - a key whose value changed: a repair.
      // Reporting only "appearance was repaired" was the gap: it holds for any of five fields and leaves the
      // reader to open the file and compare them by hand.
      const keys = new Set([...Object.keys(before), ...Object.keys(after)])
      const changed: string[] = []
      const dropped: string[] = []
      const filled: string[] = []
      for (const key of keys) {
        const had = Object.prototype.hasOwnProperty.call(before, key)
        const has = Object.prototype.hasOwnProperty.call(after, key)
        if (had && !has) dropped.push(key)
        // Three facts, not two. A key the file never mentioned and the rule supplied is a **completion**:
        // it is what every older file looks like after a field is added, and calling it a repair makes the
        // log say "appearance was repaired" on every upgrade - noise that teaches people to skip the line
        // that matters. A key the file did mention with a different value is a repair.
        else if (!had && has) filled.push(key)
        else if (!sameValue(before[key], after[key])) changed.push(key)
      }
      const retired = new Set(spec.retired ?? [])
      for (let index = dropped.length - 1; index >= 0; index--) {
        const key = dropped[index] as string
        if (retired.has(key)) dropped.splice(index, 1)
      }
      const parts: string[] = []
      if (changed.length > 0) parts.push(`fields ${changed.join(', ')}`)
      // Dropped keys are deliberately **not** mentioned here: they are reported as unknown keys by the
      // caller, and saying the same fact twice would make one dropped field look like two findings.
      // `exactOptionalPropertyTypes` is on in the strict config: an optional property may be absent, not
      // present-and-undefined, so the note is added only when there is something to say.
      const note = parts.length > 0 ? `repaired by the field's own rules: ${parts.join('; ')}` : null
      return {
        ok: true,
        value: repaired,
        ...(note === null ? {} : { note }),
        droppedKeys: dropped,
        filledKeys: filled
      }
    }

    default:
      return { ok: false, reason: 'unknown field kind' }
  }
}

/**
 * Reads `raw` against `schema`.
 *
 * The returned value contains **exactly** the declared keys, nested ones included: that property is
 * the whole point, and it is what the "no extras survive" test pins.
 */
export const parseWithSchema = <T extends Record<string, unknown>>(schema: Schema, raw: unknown): ParsedStore<T> => {
  const report: SchemaReport = { unknown: [], repaired: [], missing: [] }

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    // A file whose root is not an object has no field to blame; say that once instead of once per key.
    report.repaired.push({ key: '', reason: `root is not an object (${describe(raw)})` })
    return { value: defaultsOf(schema) as T, report }
  }

  const source = raw as Record<string, unknown>
  for (const key of Object.keys(source)) {
    if (!Object.prototype.hasOwnProperty.call(schema, key)) report.unknown.push(key)
  }

  const value: Record<string, unknown> = {}
  for (const [key, spec] of Object.entries(schema)) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) {
      report.missing.push(key)
      value[key] = spec.kind === 'object' && spec.nested ? defaultsOf(spec.nested) : spec.default
      continue
    }
    const read = readField(spec, source[key])
    if (!read.ok) {
      report.repaired.push({ key, reason: read.reason })
      value[key] = spec.kind === 'object' && spec.nested ? defaultsOf(spec.nested) : spec.default
      continue
    }
    if (read.note !== undefined) report.repaired.push({ key, reason: read.note })
    // A custom field's own rule drops the keys it does not recognise; naming them here keeps the promise
    // that "unknown keys do not survive" and "you are told which ones" are the same event.
    for (const droppedKey of read.droppedKeys ?? []) report.unknown.push(`${key}.${droppedKey}`)
    // A completion goes into `missing`, next to the top-level fields that were absent: same fact, same list,
    // and `describeReport` stays quiet about it because an older file missing a newer field is normal.
    for (const filledKey of read.filledKeys ?? []) report.missing.push(`${key}.${filledKey}`)
    if (spec.kind === 'object' && spec.nested) {
      const nested = parseWithSchema<Record<string, unknown>>(spec.nested, read.value)
      for (const unknown of nested.report.unknown) report.unknown.push(`${key}.${unknown}`)
      for (const repair of nested.report.repaired) report.repaired.push({ key: `${key}.${repair.key}`, reason: repair.reason })
      for (const missing of nested.report.missing) report.missing.push(`${key}.${missing}`)
      value[key] = nested.value
      continue
    }
    value[key] = read.value
  }

  return { value: value as T, report }
}

/** Every field at its default, nested objects included. Deep-copied so callers cannot share it. */
export const defaultsOf = (schema: Schema): Record<string, unknown> => {
  const value: Record<string, unknown> = {}
  for (const [key, spec] of Object.entries(schema)) {
    value[key] = spec.kind === 'object' && spec.nested ? defaultsOf(spec.nested) : structuredClone(spec.default)
  }
  return value
}

/** Whether a report says anything a person should be told about. */
export const reportIsQuiet = (report: SchemaReport): boolean =>
  report.unknown.length === 0 && report.repaired.length === 0

/**
 * One line for the log.
 *
 * Unknown keys and repairs are separate sentences because they mean different things: an unknown key
 * is "another build wrote this file", a repair is "this file disagreed with itself". Collapsing them
 * into one count loses the distinction that makes the message worth printing.
 */
export const describeReport = (file: string, report: SchemaReport): string => {
  const parts: string[] = []
  if (report.repaired.length > 0) {
    parts.push(`repaired ${report.repaired.length}: ` + report.repaired.map((r) => `${r.key || 'root'} (${r.reason})`).join(', '))
  }
  if (report.unknown.length > 0) {
    parts.push(`dropped ${report.unknown.length} unknown: ` + report.unknown.join(', '))
  }
  return parts.length === 0 ? '' : `${file}: ${parts.join('; ')}`
}
