/**
 * The offer's habit: none, every day, or every workday, and a time.
 *
 * A control rather than three buttons because the three choices are one question, and the time belongs
 * only to the two that are not "none". The file's shape and the clamping live in
 * `shared/skill-schedule.ts`; this component only draws and reports a `SchedulePick`.
 */
import type { ReactElement } from 'react'

import { useTranslate } from './use-i18n'
import type { SchedulePick } from '../../shared/skill-schedule'

const clock = (hour: number, minute: number): string =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`

export function SkillSchedulePicker({
  pick,
  onChange,
  disabled = false,
  id
}: {
  pick: SchedulePick
  onChange: (next: SchedulePick) => void
  disabled?: boolean
  id?: string
}): ReactElement {
  const t = useTranslate()
  return (
    <span className="skill-schedule-pick">
      <select
        aria-label={t('skills.scheduleLabel')}
        className="skills-action"
        disabled={disabled}
        id={id}
        onChange={(event) => onChange({ ...pick, kind: event.target.value as SchedulePick['kind'] })}
        value={pick.kind}
      >
        <option value="none">{t('skills.scheduleNone')}</option>
        <option value="daily">{t('skills.scheduleDaily')}</option>
        <option value="weekdays">{t('skills.scheduleWeekdays')}</option>
      </select>
      {pick.kind === 'none' ? null : (
        <input
          aria-label={t('skills.scheduleTime')}
          className="skills-action"
          disabled={disabled}
          onChange={(event) => {
            const [hour, minute] = event.target.value.split(':')
            onChange({ ...pick, hour: Number(hour ?? 0), minute: Number(minute ?? 0) })
          }}
          type="time"
          value={clock(pick.hour, pick.minute)}
        />
      )}
    </span>
  )
}
