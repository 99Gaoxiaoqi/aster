/**
 * The scheduled-tasks page: what is scheduled, when it next runs, and whether it is on.
 *
 * A list, not a calendar. The question this page answers is "is anything about to open a page on its
 * own?", and a row that says `每天 9:00 · 明天 9:00 · 开` answers it in one line.
 *
 * Two decisions worth naming:
 *
 * - **A task that is off still shows its next time**, greyed by its own word rather than by an empty
 *   cell: "off, would run tomorrow 9:00" is different from "off, never" and a person switching it
 *   back on wants to know which one they are getting.
 * - **The sentence box refuses** rather than guesses. `schedule-text.ts` decides, and the reason is
 *   shown as a catalogue key; a typo that silently became midnight is the failure worth avoiding.
 *
 * The bridge is the preload's own `scheduled` member, typed by the IPC contract:
 * `aster:scheduled:list` used to be owned by another lane and guessed here through a cast. Now the
 * shape has one source, and a renamed member is a compile error at this call site instead of an
 * undefined at runtime.
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Clock } from 'lucide-react'

import type { ScheduledTaskRow } from '../../shared/ipc'
import { settingsB7Copy } from './copy/settings-b7'
import { SettingsEmptyState } from './settings-empty-state'
import { useShell } from './store'
import { describeNext, describeSpec, parseScheduleText, type NextLabel } from './schedule-text'
import { undoOrReport } from './undo'
import { useLanguage, useTranslate } from './use-i18n'

/** A spec sentence with its numeric weekday replaced by this language's day name. */
const scheduleSentence = (t: (key: string, params?: Record<string, string | number>) => string, label: NextLabel): string => {
  const params = { ...label.params }
  if (typeof params.day === 'number') params.day = t(`schedule.day${params.day}`)
  return t(label.key, params)
}

export function ScheduleView(): ReactElement {
  const t = useTranslate()
  const copy = settingsB7Copy(useLanguage())
  const [tasks, setTasks] = useState<ScheduledTaskRow[]>([])
  const [text, setText] = useState('')
  const [reason, setReason] = useState('')
  const [notice, setNotice] = useState('')
  const [read, setRead] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const showToast = useShell((state) => state.showToast)

  const load = async (): Promise<void> => {
    try {
      setTasks(await window.aster.scheduled.list())
    } catch {
      setNotice(t('schedule.readFailed'))
    } finally {
      setRead(true)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  // Re-render once a minute so "today/tomorrow" does not go stale while the page sits open. The
  // interval is the view's business: the scheduler's own timing lives in the main process.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const submit = async (): Promise<void> => {
    const parsed = parseScheduleText(text)
    if (!parsed.ok) {
      setReason(t(parsed.reason))
      return
    }
    setReason('')
    try {
      // `null` is main refusing a spec it will not store. The list must not pretend otherwise.
      const added = await window.aster.scheduled.add({ spec: parsed.spec })
      if (added === null) {
        setNotice(t('schedule.addFailed'))
        return
      }
      setText('')
      await load()
    } catch {
      setNotice(t('schedule.addFailed'))
    }
  }

  const toggle = async (task: ScheduledTaskRow): Promise<void> => {
    try {
      await window.aster.scheduled.set({ id: task.id, enabled: !task.enabled })
      await load()
    } catch {
      setNotice(t('schedule.toggleFailed'))
    }
  }

  const remove = async (task: ScheduledTaskRow): Promise<void> => {
    const schedule = describeSpec(task.spec)
    const label = scheduleSentence(t, schedule)
    try {
      await window.aster.scheduled.remove(task.id)
      await load()
      // One press, and the undo is beside the message for five seconds. A task is a spec that can be
      // stored again unchanged, so a confirmation step would be a step the system can take instead.
      // A failed restore is reported through the same helper the other undoable lists use, rather
      // than dismissing the toast as if the task had come back.
      const run = (): Promise<void> =>
        undoOrReport(
          async () => {
            const added = await window.aster.scheduled.add({ spec: task.spec })
            if (added === null) return false
            await load()
            return true
          },
          () => showToast(t('toast.undoFailed'), { label: t('toast.retry'), run })
        )
      showToast(t('schedule.deleted', { label }), { label: t('toast.undo'), run })
    } catch {
      setNotice(t('schedule.removeFailed'))
    }
  }

  // The sentence the typed text would store, shown while typing. A format lesson in a placeholder
  // teaches once; the echo answers "did it understand me?" every time.
  const preview = text.trim() === '' ? null : parseScheduleText(text)
  const previewLabel = preview?.ok ? describeSpec(preview.spec) : null

  return (
    <section className="skills-view" aria-label={t('schedule.section')}>
      <h3>{t('schedule.section')}</h3>
      <div className="skills-row">
        <input
          className="field-control"
          value={text}
          placeholder={t('schedule.hint')}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submit()
          }}
        />
        <button type="button" className="ghost" onClick={() => void submit()}>
          {t('schedule.add')}
        </button>
      </div>

      {previewLabel !== null ? (
        <p className="skills-status">{scheduleSentence(t, previewLabel)}</p>
      ) : null}

      {reason ? <p className="skills-status">{reason}</p> : null}
      {notice ? <p className="chat-error" role="alert">{notice}</p> : null}
      {!read ? <p className="skills-status">{t('schedule.reading')}</p> : null}
      {read && tasks.length === 0 ? (
        <SettingsEmptyState
          icon={<Clock size={24} strokeWidth={1.75} />}
          title={t('schedule.empty')}
          body={copy.scheduleBody}
        />
      ) : null}

      {tasks.length > 0 ? (
        <ul className="skills-list">
          {tasks.map((task) => {
            const schedule = describeSpec(task.spec)
            const next = describeNext(task.nextAt, now)
            const label = scheduleSentence(t, schedule)
            return (
              <li key={task.id} className="skills-item">
                <span className="skills-name">{label}</span>
                <span className="skills-age">{scheduleSentence(t, next)}</span>
                <span className="switch-hit">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={task.enabled}
                    aria-label={t('schedule.toggleNamed', { label })}
                    className={`switch${task.enabled ? ' on' : ''}`}
                    onClick={() => void toggle(task)}
                  >
                    <span className="switch-knob" />
                  </button>
                </span>
                <button type="button" className="ghost" onClick={() => void remove(task)}>
                  {t('schedule.remove')}
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
