/**
 * Copy for the structured schedule picker (#261). Kept outside `messages.ts` because that catalog is
 * frozen; the weekday names and the `每天 9:00` / `每周一 9:00` sentences still come from the shared
 * catalogue through `t()` and `describeSpec()`.
 */
export type SchedulePickerLanguage = 'zh-CN' | 'en'

export interface SchedulePickerCopy {
  group: string
  frequencyLabel: string
  none: string
  daily: string
  weekly: string
  once: string
  weekdayLabel: string
  dateLabel: string
  timeLabel: string
  nextPrefix: string
  errorDate: string
  errorTime: string
  errorPast: string
  errorWeekday: string
}

const zh: SchedulePickerCopy = {
  group: '排期',
  frequencyLabel: '频率',
  none: '不排期（只手动运行）',
  daily: '每天',
  weekly: '每周',
  once: '仅一次',
  weekdayLabel: '星期',
  dateLabel: '日期',
  timeLabel: '时间',
  nextPrefix: '下次 ',
  errorDate: '请选择日期',
  errorTime: '请选择时间',
  errorPast: '这个时间已经过去了，请选一个将来的时间',
  errorWeekday: '请选择星期'
}

const en: SchedulePickerCopy = {
  group: 'Schedule',
  frequencyLabel: 'Frequency',
  none: 'No schedule (manual only)',
  daily: 'Daily',
  weekly: 'Weekly',
  once: 'Once',
  weekdayLabel: 'Weekday',
  dateLabel: 'Date',
  timeLabel: 'Time',
  nextPrefix: 'next ',
  errorDate: 'Pick a date',
  errorTime: 'Pick a time',
  errorPast: 'That time has already passed. Pick a future time.',
  errorWeekday: 'Pick a weekday'
}

export const schedulePickerCopy = (language: SchedulePickerLanguage = 'zh-CN'): SchedulePickerCopy =>
  language === 'en' ? en : zh
