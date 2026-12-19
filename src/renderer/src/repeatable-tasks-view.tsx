/**
 * The Repeatable tasks card: save a prompt template with an optional schedule, run it by hand, toggle
 * it, or delete it.
 *
 * This is the minimal closed loop of #243. The schedule sentence parser and the human labels are the
 * ones the Scheduled tasks page already uses (`schedule-text.ts` + `schedule.*` catalog keys), so the
 * same typed sentence means the same spec on both pages. Whether a task is due is decided in main by
 * `scheduler.ts`; this view only shows the computed `nextAt`.
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Repeat } from 'lucide-react'

import type { RepeatableScheduleSpec, RepeatableTaskRow } from '../../shared/ipc'
import { fillRepeatableCopy, repeatableTasksCopy } from './copy/repeatable-tasks'
import { settingsB7Copy } from './copy/settings-b7'
import { describeNext, describeSpec, parseScheduleText, type NextLabel } from './schedule-text'
import { SettingsEmptyState } from './settings-empty-state'
import { useShell } from './store'
import { useLanguage, useTranslate } from './use-i18n'

/** A spec sentence with its numeric weekday replaced by this language's day name. */
const scheduleSentence = (
  t: (key: string, params?: Record<string, string | number>) => string,
  label: NextLabel
): string => {
  const params = { ...label.params }
  if (typeof params.day === 'number') params.day = t(`schedule.day${params.day}`)
  return t(label.key, params)
}

export function RepeatableTasksView(): ReactElement {
  const t = useTranslate()
  const language = useLanguage()
  const k = repeatableTasksCopy(language)
  const copy = settingsB7Copy(language)
  const [tasks, setTasks] = useState<RepeatableTaskRow[]>([])
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [scheduleText, setScheduleText] = useState('')
  const [reason, setReason] = useState('')
  const [notice, setNotice] = useState('')
  const [read, setRead] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const showToast = useShell((state) => state.showToast)

  const load = async (): Promise<void> => {
    try {
      setTasks(await window.aster.repeatable.list())
    } catch {
      setNotice(k.readFailed)
    } finally {
      setRead(true)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  // Re-render once a minute so "today/tomorrow" does not go stale while the page sits open.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const submit = async (): Promise<void> => {
    setReason('')
    setNotice('')
    if (name.trim() === '' || prompt.trim() === '') {
      setNotice(k.invalidInput)
      return
    }
    let schedule: RepeatableScheduleSpec | null = null
    if (scheduleText.trim() !== '') {
      const parsed = parseScheduleText(scheduleText)
      if (!parsed.ok) {
        setReason(t(parsed.reason))
        return
      }
      schedule = parsed.spec
    }
    try {
      const saved = await window.aster.repeatable.save({ name, prompt, schedule })
      if (saved === null) {
        setNotice(k.saveFailed)
        return
      }
      setName('')
      setPrompt('')
      setScheduleText('')
      await load()
    } catch {
      setNotice(k.saveFailed)
    }
  }

  const toggle = async (task: RepeatableTaskRow): Promise<void> => {
    try {
      const changed = await window.aster.repeatable.set({ id: task.id, enabled: !task.enabled })
      if (!changed) setNotice(k.toggleFailed)
      else setNotice('')
      await load()
    } catch {
      setNotice(k.toggleFailed)
    }
  }

  const remove = async (task: RepeatableTaskRow): Promise<void> => {
    try {
      const removed = await window.aster.repeatable.remove(task.id)
      if (!removed) setNotice(k.removeFailed)
      else setNotice('')
      await load()
    } catch {
      setNotice(k.removeFailed)
    }
  }

  const run = async (task: RepeatableTaskRow): Promise<void> => {
    try {
      const answer = await window.aster.repeatable.run(task.id)
      if (answer === null || !answer.accepted) {
        setNotice(k.runFailed)
        return
      }
      setNotice('')
      showToast(fillRepeatableCopy(k.runAccepted, { name: task.name }))
    } catch {
      setNotice(k.runFailed)
    }
  }

  const preview = scheduleText.trim() === '' ? null : parseScheduleText(scheduleText)
  const previewLabel = preview?.ok ? describeSpec(preview.spec) : null

  return (
    <section className="skills-view" aria-label={k.title}>
      <h3>{k.title}</h3>
      <p className="skills-status">{k.hint}</p>
      <div className="skills-row">
        <input
          className="field-control"
          value={name}
          placeholder={k.namePlaceholder}
          aria-label={k.namePlaceholder}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="skills-row">
        <textarea
          className="field-textarea"
          rows={3}
          value={prompt}
          placeholder={k.promptPlaceholder}
          aria-label={k.promptPlaceholder}
          onChange={(event) => setPrompt(event.target.value)}
        />
      </div>
      <div className="skills-row">
        <input
          className="field-control"
          value={scheduleText}
          placeholder={k.schedulePlaceholder}
          aria-label={k.schedulePlaceholder}
          onChange={(event) => setScheduleText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submit()
          }}
        />
        <button type="button" className="ghost" onClick={() => void submit()}>
          {k.save}
        </button>
      </div>
      <p className="skills-status">{k.scheduleHint}</p>
      {previewLabel !== null ? <p className="skills-status">{scheduleSentence(t, previewLabel)}</p> : null}

      {reason ? <p className="skills-status">{reason}</p> : null}
      {notice ? <p className="chat-error" role="alert">{notice}</p> : null}
      {!read ? <p className="skills-status">{k.reading}</p> : null}
      {read && tasks.length === 0 ? (
        <SettingsEmptyState
          icon={<Repeat size={24} strokeWidth={1.75} />}
          title={k.empty}
          body={copy.repeatableBody}
        />
      ) : null}

      {tasks.length > 0 ? (
        <ul className="skills-list">
          {tasks.map((task) => {
            const scheduleLabel =
              task.schedule === null ? k.manualOnly : scheduleSentence(t, describeSpec(task.schedule))
            const nextLabel =
              task.schedule === null
                ? k.manualOnly
                : scheduleSentence(t, describeNext(task.nextAt, now))
            return (
              <li key={task.id} className="skills-item">
                <span className="skills-name">{task.name}</span>
                <span className="skills-age">
                  {scheduleLabel} · {nextLabel}
                </span>
                <button type="button" className="ghost" onClick={() => void run(task)}>
                  {k.run}
                </button>
                <span className="switch-hit">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={task.enabled}
                    aria-label={fillRepeatableCopy(k.toggleNamed, { name: task.name })}
                    className={`switch${task.enabled ? ' on' : ''}`}
                    onClick={() => void toggle(task)}
                  >
                    <span className="switch-knob" />
                  </button>
                </span>
                <button type="button" className="ghost" onClick={() => void remove(task)}>
                  {k.remove}
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
