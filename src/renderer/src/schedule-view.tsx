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
 * The bridge is declared locally and cast once: `aster:scheduled:list` is owned by another lane and
 * is not in the preload types yet, the same trade `spaces-bar.tsx` makes.
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { describeNext, describeSpec, parseScheduleText, type ScheduleSpec } from './schedule-text'
import { useTranslate } from './use-i18n'

interface ScheduledTask {
  id: string
  spec: ScheduleSpec
  lastRunAt: number | null
  nextAt: number | null
  enabled: boolean
}

interface ScheduleBridge {
  list: () => Promise<ScheduledTask[]>
  add: (request: { spec: ScheduleSpec }) => Promise<{ id: string; nextAt: number | null }>
  remove: (id: string) => Promise<void>
  set: (request: { id: string; enabled: boolean }) => Promise<void>
}

const bridge = (): ScheduleBridge | undefined =>
  (window.aster as unknown as { scheduled?: ScheduleBridge } | undefined)?.scheduled

export function ScheduleView(): ReactElement {
  const t = useTranslate()
  const [tasks, setTasks] = useState<ScheduledTask[]>([])
  const [text, setText] = useState('')
  const [reason, setReason] = useState('')
  const [notice, setNotice] = useState('')
  const [read, setRead] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const load = async (): Promise<void> => {
    const channel = bridge()
    if (!channel) {
      setNotice(t('schedule.readFailed'))
      setRead(true)
      return
    }
    try {
      setTasks(await channel.list())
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
    const channel = bridge()
    if (!channel) {
      setNotice(t('schedule.addFailed'))
      return
    }
    try {
      await channel.add({ spec: parsed.spec })
      setText('')
      await load()
    } catch {
      setNotice(t('schedule.addFailed'))
    }
  }

  const toggle = async (task: ScheduledTask): Promise<void> => {
    const channel = bridge()
    if (!channel) return
    try {
      await channel.set({ id: task.id, enabled: !task.enabled })
      await load()
    } catch {
      setNotice(t('schedule.removeFailed'))
    }
  }

  const remove = async (task: ScheduledTask): Promise<void> => {
    const channel = bridge()
    if (!channel) return
    try {
      await channel.remove(task.id)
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
                <button type="button" className="skills-input" onClick={() => void remove(task)}>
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
