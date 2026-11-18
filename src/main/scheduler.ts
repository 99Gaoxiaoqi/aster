/**
 * When a scheduled task runs, and what happens to the runs nobody was there for.
 *
 * ## The decision this file makes
 *
 * A missed run is **not** made up later. If the app was closed at 09:00 for three days and opens at
 * noon, the task does not fire three times; those three occurrences are skipped and reported as
 * skipped, and the next run is tomorrow at 09:00.
 *
 * Why: catching up turns "the app was closed" into "N page loads in a row the moment you open it".
 * For a scheduled task that is a shock, not a service - and the person did not ask for three of
 * anything, they asked for one at nine. A skipped count is something the UI can say out loud
 * ("3 runs were missed while Aster was closed"), which is honest; a silent burst is not.
 *
 * The rule needs "was anybody watching?" and the only evidence for that is the tick itself. So a
 * tick that finds exactly one pending occurrence runs it - we were here when it came due - while a
 * tick that finds several knows the app was not: at most one of them could have been witnessed.
 *
 * ## Why there is no timer in here
 *
 * Every function is driven by a `now` argument and the driver calls `tick()`. A `setInterval` in
 * this module would make the behaviour untestable without fake clocks, and would tie the logic to
 * the main process. Wiring the interval belongs in `index.ts`.
 *
 * ## Time zone
 *
 * All arithmetic is on **local** calendar fields: a task at 09:00 means 09:00 where the person is,
 * including after a daylight-saving change, because the instants are built with the local `Date`
 * constructor rather than by adding 24-hour multiples to a timestamp. Two consequences are handled
 * explicitly rather than papered over:
 *   - adding a day means "the same wall-clock time on the next calendar day", which is not always
 *     86 400 000 ms later;
 *   - a wall-clock time that does not exist on some day (the spring-forward gap) is built by the
 *     platform as the instant one hour later. That is the platform's answer and it is recorded here
 *     instead of being corrected by a second, disagreeing rule.
 */

/** A time of day on the person's own clock. */
export interface LocalTime {
  hour: number
  minute: number
}

export type ScheduleSpec =
  | { kind: 'daily'; at: LocalTime }
  /** `weekday` is 0 for Sunday through 6 for Saturday, as `Date#getDay` reports it. */
  | { kind: 'weekly'; weekday: number; at: LocalTime }
  /** One instant, already resolved to epoch milliseconds. */
  | { kind: 'once'; at: number }

export interface ScheduleState {
  spec: ScheduleSpec
  /** The last occurrence this scheduler ran, or null if it has never run. */
  lastRunAt: number | null
  /** When this schedule started existing, which is where counting starts if it has never run. */
  since: number
}

export interface TickOutcome {
  /** The occurrence to run now, if exactly one came due since the last run. */
  runAt: number | null
  /** Occurrences that came due and were not run because the app was not open for them. */
  skipped: number
  /** When the next run is due after this tick, for display. */
  nextAt: number | null
}

const MINUTE = 60_000

const assertLocalTime = (at: LocalTime): void => {
  if (!Number.isInteger(at.hour) || at.hour < 0 || at.hour > 23) throw new Error('hour must be 0-23')
  if (!Number.isInteger(at.minute) || at.minute < 0 || at.minute > 59) throw new Error('minute must be 0-59')
}

/** The instant of `at` on the local calendar day that contains `dayMs`. */
export const occurrenceOnDay = (dayMs: number, at: LocalTime): number => {
  assertLocalTime(at)
  const day = new Date(dayMs)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), at.hour, at.minute, 0, 0).getTime()
}

/** The local calendar day `offset` days after the one containing `dayMs`. */
const shiftDay = (dayMs: number, offset: number): number => {
  const day = new Date(dayMs)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, 12, 0, 0, 0).getTime()
}

/**
 * The first occurrence strictly after `afterMs`, or null for a one-off that has already passed.
 *
 * Weekly schedules look at most eight days ahead: seven is enough to reach the next matching
 * weekday from any day, and the eighth covers the case where today matches but its time has passed.
 */
export const nextOccurrenceAfter = (spec: ScheduleSpec, afterMs: number): number | null => {
  if (spec.kind === 'once') return spec.at > afterMs ? spec.at : null
  for (let offset = 0; offset <= 8; offset += 1) {
    const dayMs = shiftDay(afterMs, offset)
    if (spec.kind === 'weekly' && new Date(dayMs).getDay() !== spec.weekday) continue
    const candidate = occurrenceOnDay(dayMs, spec.at)
    if (candidate > afterMs) return candidate
  }
  return null
}

/** Every occurrence in `(afterMs, untilMs]`, oldest first. */
export const occurrencesBetween = (spec: ScheduleSpec, afterMs: number, untilMs: number): number[] => {
  const found: number[] = []
  // Bounded by day count, not by a magic iteration limit: a closed app for a year on a daily
  // schedule is 365 entries, which is cheap, and a `while` with no bound is a hang waiting to happen.
  const days = Math.ceil((untilMs - afterMs) / (24 * 60 * MINUTE)) + 2
  if (spec.kind === 'once') return spec.at > afterMs && spec.at <= untilMs ? [spec.at] : []
  for (let offset = 0; offset <= days; offset += 1) {
    const dayMs = shiftDay(afterMs, offset)
    if (dayMs > untilMs + 24 * 60 * MINUTE) break
    if (spec.kind === 'weekly' && new Date(dayMs).getDay() !== spec.weekday) continue
    const candidate = occurrenceOnDay(dayMs, spec.at)
    if (candidate > afterMs && candidate <= untilMs) found.push(candidate)
  }
  return found
}

/**
 * What one tick should do.
 *
 * Counting starts at `state.since` when the task has never run: reading null as "ran at the epoch"
 * would fire once for every day since 1970, and a task added to a running scheduler would inherit
 * the backlog of a schedule it was not part of.
 */
export const dueAt = (state: ScheduleState, now: number): TickOutcome => {
  const from = state.lastRunAt ?? state.since
  const pending = occurrencesBetween(state.spec, from, now)
  // `pending[0]` is read once, and read as possibly undefined: tsconfig.node.json turns on
  // noUncheckedIndexedAccess, so the length check alone does not make the index safe to the compiler
  // - and it is the stricter config, not the test one, that compiles src/main.
  const [only] = pending
  if (only === undefined) {
    return { runAt: null, skipped: 0, nextAt: nextOccurrenceAfter(state.spec, now) }
  }
  if (pending.length === 1) {
    return { runAt: only, skipped: 0, nextAt: nextOccurrenceAfter(state.spec, now) }
  }
  // More than one occurrence inside a single tick window: the app was not open for at least one of
  // them, so none of them is run now. They are counted so the UI can be honest about it.
  return { runAt: null, skipped: pending.length, nextAt: nextOccurrenceAfter(state.spec, now) }
}

export interface ScheduledTask {
  id: string
  spec: ScheduleSpec
}

/**
 * Holds one state per task and answers `tick()`.
 *
 * Deliberately small: no timers, no persistence, no IPC. It exists so the decision above can be
 * exercised without a window, and so `index.ts` has one place to ask "anything due?".
 */
export class Scheduler {
  private readonly states = new Map<string, ScheduleState>()

  constructor(
    tasks: readonly ScheduledTask[],
    private readonly now: () => number = Date.now
  ) {
    const since = this.now()
    for (const task of tasks) {
      this.states.set(task.id, { spec: task.spec, lastRunAt: null, since })
    }
  }

  /** Adds or replaces a task. A new task starts counting from now, so it never backfills. */
  set(task: ScheduledTask): void {
    const existing = this.states.get(task.id)
    this.states.set(task.id, {
      spec: task.spec,
      lastRunAt: existing?.lastRunAt ?? null,
      since: existing?.since ?? this.now()
    })
  }

  remove(id: string): void {
    this.states.delete(id)
  }

  state(id: string): ScheduleState | undefined {
    const found = this.states.get(id)
    return found ? { ...found } : undefined
  }

  /**
   * One tick: returns the tasks to run now, plus how many occurrences each one skipped.
   *
   * `lastRunAt` moves forward on both paths. A skipped occurrence that was not recorded as handled
   * would be reported as skipped again on every following tick, forever.
   */
  tick(): Array<{ id: string; runAt: number | null; skipped: number; nextAt: number | null }> {
    const now = this.now()
    const results: Array<{ id: string; runAt: number | null; skipped: number; nextAt: number | null }> = []
    for (const [id, state] of this.states) {
      const outcome = dueAt(state, now)
      if (outcome.runAt !== null || outcome.skipped > 0) {
        this.states.set(id, { ...state, lastRunAt: outcome.skipped > 0 ? now : outcome.runAt })
      }
      results.push({ id, ...outcome })
    }
    return results
  }
}
