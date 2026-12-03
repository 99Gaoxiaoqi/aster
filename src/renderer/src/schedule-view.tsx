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

import type { ScheduledTaskRow } from '../../shared/ipc'
import { describeNext, describeSpec, parseScheduleText } from './schedule-text'
import { useTranslate } from './use-i18n'

export function ScheduleView(): ReactElement {
  const t = useTranslate()
  const [tasks, setTasks] = useState<ScheduledTaskRow[]>([])
  const [text, setText] = useState('')
  const [reason, setReason] = useState('')
  const [notice, setNotice] = useState('')
  const [read, setRead] = useState(false)
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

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
      setNotice(t('schedule.removeFailed'))
    }
  }

  const remove = async (task: ScheduledTaskRow): Promise<void> => {
    try {
      await window.aster.scheduled.remove(task.id)
      setConfirmRemoveId(null)
      await load()
    } catch {
      setNotice(t('schedule.removeFailed'))
    }
  }

  return (
    <section className="skills-view" aria-label={t('schedule.section')}>
      <div className="skills-row">
        <input
          className="skills-input"
          value={text}
          placeholder={t('schedule.hint')}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submit()
          }}
        />
        <button type="button" className="skills-input" onClick={() => void submit()}>
          {t('schedule.add')}
        </button>
      </div>

      {reason ? <p className="skills-status">{reason}</p> : null}
      {notice ? <p className="skills-status">{notice}</p> : null}
      {!read ? <p className="skills-status">{t('schedule.reading')}</p> : null}
      {read && tasks.length === 0 ? <p className="skills-empty">{t('schedule.empty')}</p> : null}

      {tasks.length > 0 ? (
        <ul className="skills-list">
          {tasks.map((task) => {
            const schedule = describeSpec(task.spec)
            const next = describeNext(task.nextAt, now)
            return (
              <li key={task.id} className="skills-item">
                <span className="skills-name">{t(schedule.key, schedule.params)}</span>
                <span className="skills-age">{t(next.key, next.params)}</span>
                <button type="button" className="skills-input" onClick={() => void toggle(task)}>
                  {task.enabled ? t('schedule.disable') : t('schedule.enable')}
                </button>
                {confirmRemoveId === task.id ? (
                  <>
                    {/* Removing a task cannot be undone from this list, so it takes a second press. */}
                    <button type="button" className="skills-input" onClick={() => void remove(task)}>
                      {t('schedule.confirmRemove')}
                    </button>
                    <button type="button" className="skills-input" onClick={() => setConfirmRemoveId(null)}>
                      {t('schedule.cancel')}
                    </button>
                  </>
                ) : (
                  <button type="button" className="skills-input" onClick={() => setConfirmRemoveId(task.id)}>
                    {t('schedule.remove')}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
