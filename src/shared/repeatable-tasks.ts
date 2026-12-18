/**
 * Repeatable tasks: a saved prompt that can run on a schedule or by hand.
 *
 * The minimal closed loop of #243: save a template, list it, enable/disable it, delete it, run it
 * now, and let the main-process runner fire it when `scheduler.ts` says it is due. Broader product
 * work (flow steps, tables, run history, revisions, password vault) is deliberately not modelled
 * here.
 *
 * Shapes are duplicated from `ipc.ts`'s scheduled spec rather than imported from it, because
 * `ipc.ts` imports these types: the other direction would be a static import cycle. The union is
 * structurally identical to `ScheduledSpec` and `main/scheduler.ts`'s `ScheduleSpec`.
 */

export interface RepeatableLocalTime {
  hour: number
  minute: number
}

export type RepeatableScheduleSpec =
  | { kind: 'daily'; at: RepeatableLocalTime }
  | { kind: 'weekly'; weekday: number; at: RepeatableLocalTime }
  | { kind: 'once'; at: number }

export interface RepeatableTaskRow {
  id: string
  name: string
  prompt: string
  /** `null` means manual-only: the runner never fires it on its own. */
  schedule: RepeatableScheduleSpec | null
  enabled: boolean
  lastRunAt: number | null
  nextAt: number | null
  createdAt: number
  updatedAt: number
}

export interface RepeatableTaskInput {
  /** Omitted on create; an id that does not exist is refused rather than recreated. */
  id?: string
  name: string
  prompt: string
  schedule?: RepeatableScheduleSpec | null
  enabled?: boolean
}

export interface CleanRepeatableTaskInput {
  id: string | null
  name: string
  prompt: string
  schedule: RepeatableScheduleSpec | null
  enabled: boolean
}

export const REPEATABLE_NAME_MAX = 80
export const REPEATABLE_PROMPT_MAX = 4000

const readTime = (value: unknown): RepeatableLocalTime | null => {
  if (typeof value !== 'object' || value === null) return null
  const source = value as { hour?: unknown; minute?: unknown }
  if (typeof source.hour !== 'number' || !Number.isInteger(source.hour) || source.hour < 0 || source.hour > 23) {
    return null
  }
  if (
    typeof source.minute !== 'number' ||
    !Number.isInteger(source.minute) ||
    source.minute < 0 ||
    source.minute > 59
  ) {
    return null
  }
  return { hour: source.hour, minute: source.minute }
}

/** A schedule spec this build will store, or null. */
export const sanitizeRepeatableSchedule = (value: unknown): RepeatableScheduleSpec | null => {
  if (typeof value !== 'object' || value === null) return null
  const source = value as { kind?: unknown; at?: unknown; weekday?: unknown }
  if (source.kind === 'daily') {
    const at = readTime(source.at)
    return at === null ? null : { kind: 'daily', at }
  }
  if (source.kind === 'weekly') {
    const at = readTime(source.at)
    const weekday = source.weekday
    if (
      at === null ||
      typeof weekday !== 'number' ||
      !Number.isInteger(weekday) ||
      weekday < 0 ||
      weekday > 6
    ) {
      return null
    }
    return { kind: 'weekly', weekday, at }
  }
  if (source.kind === 'once') {
    if (typeof source.at !== 'number' || !Number.isFinite(source.at)) return null
    return { kind: 'once', at: source.at }
  }
  return null
}

/**
 * Main-process validation for save requests. The renderer trims and parses too, but main never trusts
 * it: a blank prompt or an out-of-range hour would otherwise be stored and fire nothing useful.
 */
export const sanitizeRepeatableInput = (value: unknown): CleanRepeatableTaskInput | null => {
  if (typeof value !== 'object' || value === null) return null
  const source = value as Record<string, unknown>
  const id = typeof source.id === 'string' && source.id !== '' ? source.id : null
  const name = typeof source.name === 'string' ? source.name.trim() : ''
  if (name === '' || name.length > REPEATABLE_NAME_MAX) return null
  const prompt = typeof source.prompt === 'string' ? source.prompt.trim() : ''
  if (prompt === '' || prompt.length > REPEATABLE_PROMPT_MAX) return null
  const schedule =
    source.schedule === undefined || source.schedule === null
      ? null
      : sanitizeRepeatableSchedule(source.schedule)
  if (source.schedule !== undefined && source.schedule !== null && schedule === null) return null
  const enabled = source.enabled === undefined ? true : typeof source.enabled === 'boolean' ? source.enabled : null
  if (enabled === null) return null
  return { id, name, prompt, schedule, enabled }
}
