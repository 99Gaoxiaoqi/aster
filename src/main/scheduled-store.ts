/**
 * The scheduled tasks behind the settings page: what is stored, and when each one is next due.
 *
 * `scheduler.ts` owns the question "when is this spec due?"; this file owns the list and its file. Keeping the
 * two apart is what lets the timing rules stay a pure test target while persistence stays here, next to the
 * `ipcMain` handlers that call it.
 *
 * The file is small and rewritten whole: there are tens of tasks at most, and a rewrite cannot leave a
 * half-written task at the end of an append-only log. Writes go through a temporary file and a rename, so a
 * crash leaves the old list intact rather than a truncated one.
 *
 * `nextAt` is computed on every read, never stored: a stored next time is wrong the moment the clock passes it,
 * and a row that says "tomorrow 9:00" weeks after tomorrow is exactly the kind of quiet wrongness this app keeps
 * having to remove. A disabled task still gets a next time - the page draws it greyed, because "off, would run
 * tomorrow" is different from "off, never".
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { nextOccurrenceAfter, type LocalTime, type ScheduleSpec } from './scheduler'

export interface ScheduledTaskRow {
  id: string
  spec: ScheduleSpec
  lastRunAt: number | null
  nextAt: number | null
  enabled: boolean
}

interface StoredTask {
  id: string
  spec: ScheduleSpec
  lastRunAt: number | null
  enabled: boolean
}

const readTime = (value: unknown): LocalTime | null => {
  if (typeof value !== 'object' || value === null) return null
  const source = value as { hour?: unknown; minute?: unknown }
  const hour = source.hour
  const minute = source.minute
  if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23) return null
  if (typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0 || minute > 59) return null
  return { hour, minute }
}

/**
 * What a caller sent, or null.
 *
 * The renderer parses `每天 9:00` strictly, but the main process does not trust the renderer: a spec with
 * `hour: 25` would make `nextOccurrenceAfter` compute a time the page then prints. Invalid input is refused here
 * so `add` can answer null and the view can say the list did not change.
 */
export const sanitizeSpec = (value: unknown): ScheduleSpec | null => {
  if (typeof value !== 'object' || value === null) return null
  const source = value as { kind?: unknown; at?: unknown; weekday?: unknown }
  if (source.kind === 'daily') {
    const at = readTime(source.at)
    return at === null ? null : { kind: 'daily', at }
  }
  if (source.kind === 'weekly') {
    const at = readTime(source.at)
    const weekday = source.weekday
    if (at === null || typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      return null
    }
    return { kind: 'weekly', weekday, at }
  }
  if (source.kind === 'once') {
    const at = source.at
    if (typeof at !== 'number' || !Number.isFinite(at)) return null
    return { kind: 'once', at }
  }
  return null
}

const sanitizeTask = (value: unknown): StoredTask | null => {
  if (typeof value !== 'object' || value === null) return null
  const source = value as { id?: unknown; spec?: unknown; lastRunAt?: unknown; enabled?: unknown }
  if (typeof source.id !== 'string' || source.id === '') return null
  const spec = sanitizeSpec(source.spec)
  if (spec === null) return null
  const lastRunAt =
    typeof source.lastRunAt === 'number' && Number.isFinite(source.lastRunAt) ? source.lastRunAt : null
  return { id: source.id, spec, lastRunAt, enabled: source.enabled !== false }
}

export class ScheduledStore {
  private tasks: StoredTask[]

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {
    this.tasks = this.read()
  }

  list(): ScheduledTaskRow[] {
    const at = this.now()
    return this.tasks.map((task) => ({ ...task, nextAt: nextOccurrenceAfter(task.spec, at) }))
  }

  /** Adds a task, or returns null when the spec is one this store refuses to store. */
  add(spec: unknown): { id: string; nextAt: number | null } | null {
    const clean = sanitizeSpec(spec)
    if (clean === null) return null
    const task: StoredTask = { id: randomUUID(), spec: clean, lastRunAt: null, enabled: true }
    this.tasks.push(task)
    this.write()
    return { id: task.id, nextAt: nextOccurrenceAfter(clean, this.now()) }
  }

  remove(id: unknown): boolean {
    if (typeof id !== 'string') return false
    const before = this.tasks.length
    this.tasks = this.tasks.filter((task) => task.id !== id)
    if (this.tasks.length === before) return false
    this.write()
    return true
  }

  setEnabled(id: unknown, enabled: unknown): boolean {
    if (typeof id !== 'string' || typeof enabled !== 'boolean') return false
    const task = this.tasks.find((entry) => entry.id === id)
    if (task === undefined || task.enabled === enabled) return false
    task.enabled = enabled
    this.write()
    return true
  }

  private read(): StoredTask[] {
    if (!existsSync(this.file)) return []
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as { tasks?: unknown }
      if (!Array.isArray(parsed.tasks)) return []
      return parsed.tasks.flatMap((entry) => {
        const task = sanitizeTask(entry)
        return task === null ? [] : [task]
      })
    } catch {
      // A corrupted file reads as an empty list. That is a visible state ("nothing scheduled") rather than a
      // crash on startup; the next write replaces the unreadable file with a valid one.
      return []
    }
  }

  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const temporary = join(dirname(this.file), `.${Date.now()}.scheduled.tmp`)
    writeFileSync(temporary, JSON.stringify({ version: 1, tasks: this.tasks }, null, 2), 'utf8')
    renameSync(temporary, this.file)
  }
}
