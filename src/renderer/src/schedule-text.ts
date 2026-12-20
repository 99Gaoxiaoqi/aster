/**
 * The text a person types to schedule something, turned into a `ScheduleSpec`.
 *
 * Deliberately a small, closed set of sentences rather than a cron expression: `每天 9:00` is what
 * someone means, and a cron field is what they would have to look up. Parsing lives in the renderer
 * because this is a way of *typing* a schedule, not a property of one - the main process only ever
 * sees the spec, so it never has to understand Chinese.
 *
 * The parser is strict and says which part it did not understand. Guessing is the bad outcome: a
 * typo that silently becomes "daily at 00:00" fires a page load at midnight, and nothing in the
 * interface would have said so.
 *
 * ## Cut 15 (#261)
 *
 * 刀 15 起 UI 改走选择器，parseScheduleText 已无 UI 调用，删除另开一刀。The UI now uses the structured
 * picker (`schedule-picker.tsx`); `parseScheduleText` is kept because its tests still run and the
 * `schedule.*` keys it names live in the frozen `messages.ts` catalogue.
 *
 * ## Weekday numbering
 *
 * `0` is Sunday, matching `Date#getDay` and `scheduler.ts`, so `每周日` and `每周天` both mean 0.
 * `周一` is 1. Getting this wrong shifts every weekly task by a day and looks correct in the list.
 *
 * ## Why the types are declared here instead of imported
 *
 * The authoritative shapes are in `src/main/scheduler.ts`, and a renderer file may not import from
 * `src/main` at all: `tsconfig.web.json` includes only `src/renderer/**` and `src/shared/**`, so the
 * import is a compile error (TS6307), not a style preference. These are structural mirrors.
 *
 * A mirror that is never checked would drift, so the test for this module imports **both** files,
 * runs `scheduler.ts`'s own `nextOccurrenceAfter` over every spec this parser produces, and fails if
 * the main process rejects one. Types are erased at runtime; that test is what actually holds the
 * two shapes together.
 */

export interface LocalTime {
  hour: number
  minute: number
}

export type ScheduleSpec =
  | { kind: 'daily'; at: LocalTime }
  | { kind: 'weekly'; weekday: number; at: LocalTime }
  | { kind: 'once'; at: number }

export interface ParsedSchedule {
  ok: true
  spec: ScheduleSpec
}

export interface RejectedSchedule {
  ok: false
  /** Catalog key explaining what was expected; never a sentence assembled in code. */
  reason: 'schedule.badDaily' | 'schedule.badWeekly' | 'schedule.badOnce'
}

export type ScheduleParse = ParsedSchedule | RejectedSchedule

const WEEKDAYS: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6
}

/**
 * `9:00`, `09:00`, `9点`, `9点30`, `9：30` - the shapes a person actually types.
 *
 * Returns null for anything out of range rather than clamping: `25:00` is a typo, and a schedule
 * silently moved to 23:00 is worse than one refused.
 */
const readTime = (hourText: string | undefined, first: string | undefined, second: string | undefined): LocalTime | null => {
  if (hourText === undefined) return null
  const hour = Number(hourText)
  const minuteText = first ?? second ?? '0'
  const minute = Number(minuteText)
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null
  return { hour, minute }
}

/**
 * The same three sentences in English.
 *
 * Not politeness: the placeholder shown to an English reader is "every day at 9:00", so a parser that
 * only accepts the Chinese form promises something the code does not do. Both spellings land on the
 * same spec, and the tests run each of them, because a second grammar that is never exercised is
 * the same as not having it.
 */
const EN_DAILY = /^(?:every\s+day|daily)\s+(?:at\s+)?(\d{1,2})\s*[:.]\s*(\d{1,2})$/
const EN_WEEKLY = /^every\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+(?:at\s+)?(\d{1,2})\s*[:.]\s*(\d{1,2})$/
const EN_ONCE = /^once\s+(?:on\s+)?(\d{4})-(\d{1,2})-(\d{1,2})\s+(?:at\s+)?(\d{1,2})\s*[:.]\s*(\d{1,2})$/
const EN_WEEKDAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6
}
const DAILY = /^每天\s*(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(\d{1,2})?)?$/
const WEEKLY = /^每周\s*([日天一二三四五六])\s*(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(\d{1,2})?)?$/
const ONCE = /^一次\s*(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2})\s*[:：]\s*(\d{1,2})$/

/** Reads one sentence. An empty box is the caller's business; here it is simply an unreadable one. */
/**
 * Months and days that do not exist are refused rather than rolled over: 2026-02-30 must not become
 * 2026-03-02, because the list would then show a date the person never typed.
 *
 * The instant is built through the local constructor so it is local time, exactly like the schedules
 * the main process computes; Date.UTC here would fire at 9:00 UTC, a different local hour.
 */
const buildOnce = (
  yearText: string | undefined,
  monthText: string | undefined,
  dayText: string | undefined,
  hourText: string | undefined,
  minuteText: string | undefined
): ScheduleParse => {
  if (!yearText || !monthText || !dayText || !hourText || !minuteText) {
    return { ok: false, reason: 'schedule.badOnce' }
  }
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const at = new Date(year, month - 1, day, Number(hourText), Number(minuteText), 0, 0)
  const exists = at.getFullYear() === year && at.getMonth() === month - 1 && at.getDate() === day
  if (!exists) return { ok: false, reason: 'schedule.badOnce' }
  return { ok: true, spec: { kind: 'once', at: at.getTime() } }
}
export const parseScheduleText = (text: string): ScheduleParse => {
  const trimmed = text.trim()
  const lowered = trimmed.toLowerCase()

  const enOnce = EN_ONCE.exec(lowered)
  if (enOnce) {
    const [, yearText, monthText, dayText, hourText, minuteText] = enOnce
    return buildOnce(yearText, monthText, dayText, hourText, minuteText)
  }

  const enWeekly = EN_WEEKLY.exec(lowered)
  if (enWeekly) {
    const [, name, hourText, minuteText] = enWeekly
    const weekday = name === undefined ? undefined : EN_WEEKDAYS[name]
    const at = readTime(hourText, minuteText, undefined)
    if (weekday === undefined || !at) return { ok: false, reason: 'schedule.badWeekly' }
    return { ok: true, spec: { kind: 'weekly', weekday, at } }
  }

  const enDaily = EN_DAILY.exec(lowered)
  if (enDaily) {
    const [, hourText, minuteText] = enDaily
    const at = readTime(hourText, minuteText, undefined)
    if (!at) return { ok: false, reason: 'schedule.badDaily' }
    return { ok: true, spec: { kind: 'daily', at } }
  }

  const once = ONCE.exec(trimmed)
  if (once) {
    const [, yearText, monthText, dayText, hourText, minuteText] = once
    return buildOnce(yearText, monthText, dayText, hourText, minuteText)
  }

  const weekly = WEEKLY.exec(trimmed)
  if (weekly) {
    const [, weekdayText, hourText, colonMinute, pointMinute] = weekly
    const weekday = weekdayText === undefined ? undefined : WEEKDAYS[weekdayText]
    if (weekday === undefined) return { ok: false, reason: 'schedule.badWeekly' }
    const at = readTime(hourText, colonMinute, pointMinute)
    if (!at) return { ok: false, reason: 'schedule.badWeekly' }
    return { ok: true, spec: { kind: 'weekly', weekday, at } }
  }

  const daily = DAILY.exec(trimmed)
  if (daily) {
    const [, hourText, colonMinute, pointMinute] = daily
    const at = readTime(hourText, colonMinute, pointMinute)
    if (!at) return { ok: false, reason: 'schedule.badDaily' }
    return { ok: true, spec: { kind: 'daily', at } }
  }

  // Which complaint to show: name the shape the sentence started to be. "每天" with a broken time
  // deserves "the time is wrong", not "I do not understand schedules".
  if (trimmed.startsWith('每天')) return { ok: false, reason: 'schedule.badDaily' }
  if (trimmed.startsWith('每周')) return { ok: false, reason: 'schedule.badWeekly' }
  return { ok: false, reason: 'schedule.badOnce' }
}


export interface NextLabel {
  key: string
  params?: Record<string, string | number>
}

/**
 * How an upcoming instant reads in a list: `今天 9:00`, `明天 9:00`, `周三 9:00`.
 *
 * Relative for the next two days because that is the question the list answers ("is this about to
 * happen?"), and a weekday beyond that, because "3 天后" makes a person count. A null `nextAt` - a
 * one-off that already ran - says so instead of leaving the cell blank.
 */
export const describeNext = (nextAt: number | null, now: number): NextLabel => {
  if (nextAt === null) return { key: 'schedule.nextNever' }
  const target = new Date(nextAt)
  const today = new Date(now)
  const startOfDay = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((startOfDay(target) - startOfDay(today)) / 86_400_000)
  const clock = `${target.getHours()}:${String(target.getMinutes()).padStart(2, '0')}`

  if (days <= 0) return { key: 'schedule.nextToday', params: { time: clock } }
  if (days === 1) return { key: 'schedule.nextTomorrow', params: { time: clock } }
  return { key: 'schedule.nextWeekday', params: { day: target.getDay(), time: clock } }
}

/**
 * The sentence a saved task reads as, built from its spec rather than remembered from what was typed.
 *
 * Round-tripping the typed text would show `每天9:00` in the list after the input was normalised, and
 * worse, it would keep showing the old sentence after an edit changed only the time.
 */
export const describeSpec = (spec: ScheduleSpec): NextLabel => {
  const clock = (at: LocalTime): string => `${at.hour}:${String(at.minute).padStart(2, '0')}`
  if (spec.kind === 'daily') return { key: 'schedule.textDaily', params: { time: clock(spec.at) } }
  if (spec.kind === 'weekly') {
    return { key: 'schedule.textWeekly', params: { day: spec.weekday, time: clock(spec.at) } }
  }
  const at = new Date(spec.at)
  const stamp = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} ${clock({ hour: at.getHours(), minute: at.getMinutes() })}`
  return { key: 'schedule.textOnce', params: { when: stamp } }
}

/**
 * Renderer mirror of `scheduler.ts`'s `nextOccurrenceAfter`, used only for the picker's live preview.
 *
 * The rules are not invented here: the day arithmetic is copied from `src/main/scheduler.ts` (local
 * calendar fields, at most eight days ahead) and `tests/schedule-picker.test.ts` runs the main
 * function and this mirror over every spec the picker can produce, failing on any disagreement.
 */
const occurrenceOnDay = (dayMs: number, at: LocalTime): number => {
  const day = new Date(dayMs)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), at.hour, at.minute, 0, 0).getTime()
}

const shiftDay = (dayMs: number, offset: number): number => {
  const day = new Date(dayMs)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, 12, 0, 0, 0).getTime()
}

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

/** Every catalogue key this module can produce. A test walks it against both catalogues. */
export const SCHEDULE_KEYS = [
  'schedule.section',
  'schedule.hint',
  'schedule.add',
  'schedule.remove',
  'schedule.deleted',
  'schedule.toggleNamed',
  'schedule.empty',
  'schedule.reading',
  'schedule.readFailed',
  'schedule.addFailed',
  'schedule.removeFailed',
  'schedule.nextToday',
  'schedule.nextTomorrow',
  'schedule.nextWeekday',
  'schedule.nextNever',
  'schedule.textDaily',
  'schedule.textWeekly',
  'schedule.textOnce',
  'schedule.day0',
  'schedule.day1',
  'schedule.day2',
  'schedule.day3',
  'schedule.day4',
  'schedule.day5',
  'schedule.day6',
  'schedule.badDaily',
  'schedule.badWeekly',
  'schedule.badOnce'
] as const
