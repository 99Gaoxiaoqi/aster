/**
 * The structured schedule picker (#261): repeat frequency, weekday or date, and a 24-hour time.
 *
 * The typed sentence (`schedule-text.ts`'s `parseScheduleText`) was a format lesson; the picker asks
 * the same questions as controls instead. The main process still only ever receives a `ScheduleSpec`,
 * so nothing here changes the store or the scheduler. The picker's own job is to be honest about what
 * the current selection means: a live sentence in words (`每天 9:00 · 下次 明天 9:00`) and, when the
 * choice cannot be stored, a visible error and a disabled primary action.
 *
 * Weekday numbering follows `scheduler.ts` and `schedule-text.ts`: `0` is Sunday through `6`
 * Saturday. The dropdown lists Monday first (`WEEKDAY_ORDER`), so Monday is the first option while
 * Sunday's value stays 0.
 */
import type { ReactElement, ReactNode } from 'react'

import { schedulePickerCopy, type SchedulePickerLanguage } from './copy/schedule-picker'
import {
  describeNext,
  describeSpec,
  nextOccurrenceAfter,
  type LocalTime,
  type NextLabel,
  type ScheduleSpec
} from './schedule-text'

export type Translator = (key: string, params?: Record<string, string | number>) => string

export type ScheduleFrequency = 'none' | 'daily' | 'weekly' | 'once'

export interface ScheduleDraft {
  frequency: ScheduleFrequency
  /** `0` = Sunday ... `6` = Saturday, matching `Date#getDay` and `scheduler.ts`. */
  weekday: number
  /** `YYYY-MM-DD` from the date input, or `''` when no date has been picked yet. */
  date: string
  /** `HH:MM` on the 24-hour clock. */
  time: string
}

/** The weekday options in display order: Monday first, Sunday's value 0 last. */
export const WEEKDAY_ORDER: readonly number[] = [1, 2, 3, 4, 5, 6, 0]

export const DEFAULT_TIME = '09:00'
export const DEFAULT_WEEKDAY = 1

export const defaultScheduleDraft = (frequency: ScheduleFrequency = 'daily'): ScheduleDraft => ({
  frequency,
  weekday: DEFAULT_WEEKDAY,
  date: '',
  time: DEFAULT_TIME
})

export type ScheduleDraftIssue = 'date' | 'time' | 'past' | 'weekday'
export type ScheduleDraftField = 'date' | 'time' | 'weekday'

export type ScheduleDraftResult =
  | { ok: true; spec: ScheduleSpec | null }
  | { ok: false; reason: ScheduleDraftIssue; field: ScheduleDraftField }

/** Reads `HH:MM` strictly: out-of-range hours or minutes are refused, never clamped. */
export const parseClock = (time: string): LocalTime | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (match === null) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null
  return { hour, minute }
}

const parseDate = (text: string): { year: number; month: number; day: number } | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim())
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(year, month - 1, day, 12, 0, 0, 0)
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) return null
  return { year, month, day }
}

/**
 * The spec the current controls would store, or the reason they cannot be stored.
 *
 * `none` returns `{ ok: true, spec: null }` because "no schedule" is the repeatable card's manual-only
 * row, not a schedule. `once` is the only frequency that can be invalid by time: an empty or past date
 * is refused with the field to mark; daily and weekly only require a readable clock.
 */
export const draftToSpec = (draft: ScheduleDraft, now: number): ScheduleDraftResult => {
  if (draft.frequency === 'none') return { ok: true, spec: null }
  if (draft.frequency === 'once') {
    const date = parseDate(draft.date)
    if (date === null) return { ok: false, reason: 'date', field: 'date' }
    const clock = parseClock(draft.time)
    if (clock === null) return { ok: false, reason: 'time', field: 'time' }
    const at = new Date(date.year, date.month - 1, date.day, clock.hour, clock.minute, 0, 0).getTime()
    if (at <= now) return { ok: false, reason: 'past', field: 'date' }
    return { ok: true, spec: { kind: 'once', at } }
  }
  const clock = parseClock(draft.time)
  if (clock === null) return { ok: false, reason: 'time', field: 'time' }
  if (draft.frequency === 'daily') return { ok: true, spec: { kind: 'daily', at: clock } }
  if (!Number.isInteger(draft.weekday) || draft.weekday < 0 || draft.weekday > 6) {
    return { ok: false, reason: 'weekday', field: 'weekday' }
  }
  return { ok: true, spec: { kind: 'weekly', weekday: draft.weekday, at: clock } }
}

/** A spec sentence with its numeric weekday replaced by this language's day name. */
export const localizedScheduleLabel = (t: Translator, label: NextLabel): string => {
  const params = { ...label.params }
  if (typeof params.day === 'number') params.day = t(`schedule.day${params.day}`)
  return t(label.key, params)
}

export interface SchedulePickerProps {
  value: ScheduleDraft
  onChange: (next: ScheduleDraft) => void
  /** Prefix for the error element id, so two pickers on one page never share an `aria-describedby` target. */
  idPrefix: string
  /** "Now" for validation and the next-run preview; the views pass their minute-refreshed clock. */
  now: number
  language: SchedulePickerLanguage
  t: Translator
  /** Offers the "no schedule" option first (the repeatable card's default). */
  allowNone?: boolean
  /** The primary action that follows the controls in the same wrapping row. */
  children?: ReactNode
}

export function SchedulePicker({
  value,
  onChange,
  idPrefix,
  now,
  language,
  t,
  allowNone = false,
  children
}: SchedulePickerProps): ReactElement {
  const copy = schedulePickerCopy(language)
  const result = draftToSpec(value, now)
  const errorId = `${idPrefix}-error`
  const errorText =
    result.ok
      ? null
      : result.reason === 'date'
        ? copy.errorDate
        : result.reason === 'time'
          ? copy.errorTime
          : result.reason === 'past'
            ? copy.errorPast
            : copy.errorWeekday
  const invalidField = result.ok ? null : result.field
  const preview =
    result.ok && result.spec !== null
      ? `${localizedScheduleLabel(t, describeSpec(result.spec))} · ${copy.nextPrefix}${localizedScheduleLabel(
          t,
          describeNext(nextOccurrenceAfter(result.spec, now), now)
        )}`
      : null
  const invalidState = (field: ScheduleDraftField): true | undefined => (invalidField === field ? true : undefined)
  const describedBy = (field: ScheduleDraftField): string | undefined => (invalidField === field ? errorId : undefined)

  return (
    <div className="schedule-picker" role="group" aria-label={copy.group}>
      <div className="schedule-picker-controls">
        <select
          className="field-control schedule-picker-frequency"
          aria-label={copy.frequencyLabel}
          value={value.frequency}
          onChange={(event) => onChange({ ...value, frequency: event.target.value as ScheduleFrequency })}
        >
          {allowNone ? <option value="none">{copy.none}</option> : null}
          <option value="daily">{copy.daily}</option>
          <option value="weekly">{copy.weekly}</option>
          <option value="once">{copy.once}</option>
        </select>
        {value.frequency === 'weekly' ? (
          <select
            className="field-control schedule-picker-weekday"
            aria-label={copy.weekdayLabel}
            aria-invalid={invalidState('weekday')}
            aria-describedby={describedBy('weekday')}
            value={String(value.weekday)}
            onChange={(event) => onChange({ ...value, weekday: Number(event.target.value) })}
          >
            {WEEKDAY_ORDER.map((day) => (
              <option key={day} value={String(day)}>
                {t(`schedule.day${day}`)}
              </option>
            ))}
          </select>
        ) : null}
        {value.frequency === 'once' ? (
          <input
            type="date"
            className="field-control schedule-picker-date"
            aria-label={copy.dateLabel}
            aria-invalid={invalidState('date')}
            aria-describedby={describedBy('date')}
            value={value.date}
            onChange={(event) => onChange({ ...value, date: event.target.value })}
          />
        ) : null}
        {value.frequency === 'none' ? null : (
          <input
            type="time"
            className="field-control schedule-picker-time"
            aria-label={copy.timeLabel}
            aria-invalid={invalidState('time')}
            aria-describedby={describedBy('time')}
            value={value.time}
            onChange={(event) => onChange({ ...value, time: event.target.value })}
          />
        )}
        {children}
      </div>
      {errorText === null ? null : (
        <p className="schedule-picker-error" id={errorId} role="alert">
          {errorText}
        </p>
      )}
      {preview === null ? null : (
        <p className="skills-status schedule-picker-preview" aria-live="polite">
          {preview}
        </p>
      )}
    </div>
  )
}

export interface ScheduleAddRowProps {
  draft: ScheduleDraft
  onChange: (next: ScheduleDraft) => void
  now: number
  language: SchedulePickerLanguage
  t: Translator
  addLabel: string
  onAdd: () => void
}

/** The Scheduled tasks page's add row: the picker, its validation/preview, and the Add button. */
export function ScheduleAddRow({
  draft,
  onChange,
  now,
  language,
  t,
  addLabel,
  onAdd
}: ScheduleAddRowProps): ReactElement {
  const result = draftToSpec(draft, now)
  const blocked = !result.ok || result.spec === null
  return (
    <SchedulePicker value={draft} onChange={onChange} idPrefix="scheduled" now={now} language={language} t={t}>
      <button type="button" className="ghost" disabled={blocked} onClick={onAdd}>
        {addLabel}
      </button>
    </SchedulePicker>
  )
}
