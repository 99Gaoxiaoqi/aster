/**
 * Repeatable tasks: the file behind the settings card and the runner that fires due prompts.
 *
 * Deliberately small (the minimal closed loop of #243):
 *   - `RepeatableTaskStore` keeps name + prompt template + optional schedule + enabled + lastRunAt.
 *   - `RepeatableTaskRunner.tick()` asks `scheduler.ts`'s `dueAt` which enabled tasks are due. The
 *     same rule applies as for scheduled skills: an occurrence is recorded before the prompt runs, so
 *     a failed run is not retried every minute, and several missed occurrences collapse into a
 *     skipped count instead of a burst of runs.
 *   - Manual-only tasks (`schedule === null`) are never fired by the runner; "Run now" is the IPC's
 *     direct `agent.prompt` call.
 *
 * `nextAt` is computed on read for the same reason as `scheduled-store.ts`: a stored next time goes
 * stale the moment the clock passes it.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { dueAt, nextOccurrenceAfter } from './scheduler'
import {
  sanitizeRepeatableInput,
  type RepeatableScheduleSpec,
  type RepeatableTaskRow
} from '../shared/repeatable-tasks'

interface StoredRepeatableTask {
  id: string
  name: string
  prompt: string
  schedule: RepeatableScheduleSpec | null
  enabled: boolean
  lastRunAt: number | null
  createdAt: number
  updatedAt: number
}

const sanitizeStored = (value: unknown): StoredRepeatableTask | null => {
  if (typeof value !== 'object' || value === null) return null
  const source = value as Record<string, unknown>
  if (typeof source.id !== 'string' || source.id === '') return null
  const clean = sanitizeRepeatableInput({
    name: source.name,
    prompt: source.prompt,
    schedule: source.schedule ?? null,
    enabled: source.enabled
  })
  if (clean === null) return null
  const lastRunAt =
    typeof source.lastRunAt === 'number' && Number.isFinite(source.lastRunAt) ? source.lastRunAt : null
  const createdAt =
    typeof source.createdAt === 'number' && Number.isFinite(source.createdAt) ? source.createdAt : 0
  const updatedAt =
    typeof source.updatedAt === 'number' && Number.isFinite(source.updatedAt)
      ? source.updatedAt
      : createdAt
  return {
    id: source.id,
    name: clean.name,
    prompt: clean.prompt,
    schedule: clean.schedule,
    enabled: clean.enabled,
    lastRunAt,
    createdAt,
    updatedAt
  }
}

export class RepeatableTaskStore {
  private tasks: StoredRepeatableTask[]

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {
    this.tasks = this.read()
  }

  private read(): StoredRepeatableTask[] {
    if (!existsSync(this.file)) return []
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as { tasks?: unknown }
      if (!Array.isArray(parsed.tasks)) return []
      return parsed.tasks.flatMap((entry) => {
        const task = sanitizeStored(entry)
        return task === null ? [] : [task]
      })
    } catch {
      // A corrupt file reads as an empty list; the next save replaces it with a valid one.
      return []
    }
  }

  private write(): boolean {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const temporary = join(dirname(this.file), `.${Date.now()}.repeatable.tmp`)
      writeFileSync(temporary, JSON.stringify({ version: 1, tasks: this.tasks }, null, 2), 'utf8')
      renameSync(temporary, this.file)
      return true
    } catch {
      return false
    }
  }

  private row(task: StoredRepeatableTask, at: number): RepeatableTaskRow {
    return {
      id: task.id,
      name: task.name,
      prompt: task.prompt,
      schedule: task.schedule,
      enabled: task.enabled,
      lastRunAt: task.lastRunAt,
      nextAt: task.schedule === null ? null : nextOccurrenceAfter(task.schedule, at),
      createdAt: task.createdAt,
      updatedAt: task.updatedAt
    }
  }

  list(): RepeatableTaskRow[] {
    const at = this.now()
    return this.tasks.map((task) => this.row(task, at))
  }

  /**
   * Create a task (no id) or update one (id must exist). Returns null for invalid input, an unknown
   * id, or a failed write; a failed write leaves the list unchanged.
   */
  save(value: unknown): RepeatableTaskRow | null {
    const clean = sanitizeRepeatableInput(value)
    if (clean === null) return null
    const at = this.now()
    if (clean.id !== null) {
      const index = this.tasks.findIndex((task) => task.id === clean.id)
      if (index < 0) return null
      const before = this.tasks[index] as StoredRepeatableTask
      const next: StoredRepeatableTask = {
        ...before,
        name: clean.name,
        prompt: clean.prompt,
        schedule: clean.schedule,
        enabled: clean.enabled,
        updatedAt: at
      }
      this.tasks[index] = next
      if (!this.write()) {
        this.tasks[index] = before
        return null
      }
      return this.row(next, at)
    }
    const task: StoredRepeatableTask = {
      id: randomUUID(),
      name: clean.name,
      prompt: clean.prompt,
      schedule: clean.schedule,
      enabled: clean.enabled,
      lastRunAt: null,
      createdAt: at,
      updatedAt: at
    }
    this.tasks.push(task)
    if (!this.write()) {
      this.tasks.pop()
      return null
    }
    return this.row(task, at)
  }

  remove(id: unknown): boolean {
    if (typeof id !== 'string') return false
    const before = this.tasks
    const next = before.filter((task) => task.id !== id)
    if (next.length === before.length) return false
    this.tasks = next
    if (!this.write()) {
      this.tasks = before
      return false
    }
    return true
  }

  setEnabled(id: unknown, enabled: unknown): boolean {
    if (typeof id !== 'string' || typeof enabled !== 'boolean') return false
    const task = this.tasks.find((entry) => entry.id === id)
    if (task === undefined || task.enabled === enabled) return false
    const before = task.enabled
    task.enabled = enabled
    if (!this.write()) {
      task.enabled = before
      return false
    }
    return true
  }

  /** Record when a task last ran (used by tests and by the runner through `claimDue`). */
  markRun(id: string, at: number): boolean {
    const task = this.tasks.find((entry) => entry.id === id)
    if (task === undefined) return false
    const before = task.lastRunAt
    task.lastRunAt = at
    if (!this.write()) {
      task.lastRunAt = before
      return false
    }
    return true
  }

  /**
   * Move `lastRunAt` for every due task and return the tasks that should run now. Recording happens
   * before the prompt runs: a failed run must not be retried on every tick. Missed occurrences
   * (`skipped > 0`) advance `lastRunAt` to `now` and are not returned. If the write fails, nothing
   * moves and nothing runs.
   */
  claimDue(now: number): RepeatableTaskRow[] {
    const previous = this.tasks.map((task) => task.lastRunAt)
    let changed = false
    const due: StoredRepeatableTask[] = []
    for (const task of this.tasks) {
      if (!task.enabled || task.schedule === null) continue
      const outcome = dueAt(
        { spec: task.schedule, lastRunAt: task.lastRunAt, since: task.createdAt },
        now
      )
      if (outcome.runAt === null && outcome.skipped === 0) continue
      task.lastRunAt = outcome.skipped > 0 ? now : outcome.runAt
      changed = true
      if (outcome.runAt !== null) due.push(task)
    }
    if (!changed) return []
    if (!this.write()) {
      this.tasks.forEach((task, index) => {
        task.lastRunAt = previous[index] ?? null
      })
      return []
    }
    return due.map((task) => this.row(task, now))
  }
}

export interface RepeatableTaskRunnerOptions {
  store: RepeatableTaskStore
  /** One run: hands the saved prompt to the agent. Errors are reported through `onRun`. */
  run: (task: RepeatableTaskRow) => Promise<void>
  now?: () => number
  onRun?: (task: RepeatableTaskRow, error: string | null) => void
}

export class RepeatableTaskRunner {
  private readonly now: () => number

  constructor(private readonly options: RepeatableTaskRunnerOptions) {
    this.now = options.now ?? Date.now
  }

  /** Check every repeatable task once. Returns the ids it ran, in order. */
  async tick(): Promise<string[]> {
    const due = this.options.store.claimDue(this.now())
    const ran: string[] = []
    for (const task of due) {
      ran.push(task.id)
      let error: string | null = null
      try {
        await this.options.run(task)
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught)
      }
      this.options.onRun?.(task, error)
    }
    return ran
  }
}
