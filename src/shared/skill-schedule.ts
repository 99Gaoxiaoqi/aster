/**
 * When a skill's own habit comes due.
 *
 * Two shapes, "every day" and "every workday", both on the person's local clock. The arithmetic is
 * calendar arithmetic rather than millisecond addition: 09:00 is 09:00 after a daylight-saving change,
 * and a run that was missed while the app was closed is collapsed to **one** catch-up run, not a burst
 * of however many days passed. That rule is not this app's invention and it is the one the scheduler in
 * `main/scheduler.ts` already argues for scheduled tasks; this file applies the same rule to a skill.
 *
 * Nothing here reads a file or a clock: a caller passes `now`, which keeps the boundary cases testable
 * without a fake timer.
 */
import type { SkillSchedule } from './skill-file'

/** What the skill scheduler remembers per skill: the last time it ran one, and when it started existing. */
export interface SkillScheduleState {
  lastRunAt: number | null
  /** The anchor for "first run": the file's own time, so a habit does not fire for the past. */
  since: number
}

const MINUTE = 60_000

/** The instant of `hour:minute` on the local calendar day that contains `dayMs`. */
export const occurrenceOnDay = (dayMs: number, hour: number, minute: number): number => {
  const day = new Date(dayMs)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0).getTime()
}

/** The local calendar day `offset` days after the one containing `dayMs`. */
const shiftDay = (dayMs: number, offset: number): number => {
  const day = new Date(dayMs)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, 12, 0, 0, 0).getTime()
}

/**
 * The next occurrence strictly after `afterMs`, or null when the window would be absurd.
 *
 * A daily habit looks one day ahead; a workday habit looks at most eight, which reaches the next
 * Monday from a Friday evening. Both are bounded loops rather than "add a week and hope".
 */
export const nextScheduleRun = (
  schedule: SkillSchedule,
  afterMs: number
): number | null => {
  const reach = schedule.freq === 'daily' ? 1 : 8
  for (let offset = 0; offset <= reach; offset += 1) {
    const dayMs = shiftDay(afterMs, offset)
    if (schedule.freq === 'weekdays') {
      const day = new Date(dayMs).getDay()
      if (day === 0 || day === 6) continue
    }
    const candidate = occurrenceOnDay(dayMs, schedule.hour, schedule.minute)
    if (candidate > afterMs) return candidate
  }
  return null
}

/**
 * Whether the habit has an occurrence it has not answered, at `now`.
 *
 * The anchor is the last run, or the skill's own `since` when it has never run. A missed occurrence
 * counts once: the caller runs the skill at most one time per check and records that run, so a week
 * away is one run when the app opens, never seven.
 */
export const scheduleDueAt = (
  schedule: SkillSchedule,
  state: SkillScheduleState,
  now: number
): boolean => {
  const anchor = state.lastRunAt ?? state.since
  if (anchor > now) return false
  const next = nextScheduleRun(schedule, anchor)
  if (next !== null) return next <= now
  // A workday habit on a weekend: the next occurrence is Monday, so nothing is due. This fallback is
  // only reached when eight days ahead found nothing, which cannot happen for the two shapes above,
  // and saying "not due" is safer than firing forever.
  return false
}

/** `09:00`, zero-padded, for the schedule label. */
export const scheduleClock = (schedule: SkillSchedule): string =>
  `${String(schedule.hour).padStart(2, '0')}:${String(schedule.minute).padStart(2, '0')}`

/** A schedule as it arrives over IPC, or undefined when it is not one of the two shapes. */
export const sanitizeSkillSchedule = (value: unknown): SkillSchedule | undefined => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const freq = record.freq === 'weekdays' ? 'weekdays' : record.freq === 'daily' ? 'daily' : null
  const hour = record.hour
  const minute = record.minute
  if (freq === null) return undefined
  if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23) return undefined
  if (typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0 || minute > 59) return undefined
  return { freq, hour, minute }
}

/** The main process checks once a minute; a schedule is expressed in minutes, so that is enough. */
export const SCHEDULE_TICK_MS = MINUTE

/**
 * What the three offer cards keep while the person chooses a habit.
 *
 * `none` is a value rather than `undefined` so the picker has something to show before any choice was
 * made; converting to the file's shape is `pickToSchedule`, one function, so every card writes the same
 * thing and a schedule the picker cannot express can never reach a file.
 */
export interface SchedulePick {
  kind: 'none' | 'daily' | 'weekdays'
  hour: number
  minute: number
}

export const NO_SCHEDULE: SchedulePick = { kind: 'none', hour: 9, minute: 0 }

export const pickToSchedule = (pick: SchedulePick): SkillSchedule | undefined =>
  pick.kind === 'none'
    ? undefined
    : {
        freq: pick.kind,
        hour: Math.min(23, Math.max(0, Math.trunc(pick.hour))),
        minute: Math.min(59, Math.max(0, Math.trunc(pick.minute)))
      }
