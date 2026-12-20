/**
 * The Repeatable tasks card: save a prompt template with an optional schedule, run it by hand, toggle
 * it, or delete it.
 *
 * This is the minimal closed loop of #243. Its schedule field is the same structured `SchedulePicker`
 * the Scheduled tasks page uses (#261), with one extra first option - no schedule, which stores
 * `schedule: null` and leaves the task manual-only. Whether a task is due is decided in main by
 * `scheduler.ts`; this view only shows the computed `nextAt`.
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Repeat } from 'lucide-react'

import type { RepeatableTaskRow } from '../../shared/ipc'
import {
  fillRepeatableCopy,
  repeatableTasksCopy,
  type RepeatableTasksCopy
} from './copy/repeatable-tasks'
import { settingsB7Copy } from './copy/settings-b7'
import {
  defaultScheduleDraft,
  draftToSpec,
  localizedScheduleLabel,
  SchedulePicker,
  type ScheduleDraft,
  type SchedulePickerProps,
  type Translator
} from './schedule-picker'
import { describeNext, describeSpec } from './schedule-text'
import { SettingsEmptyState } from './settings-empty-state'
import { useShell } from './store'
import { useLanguage, useTranslate } from './use-i18n'

export interface RepeatableTasksFormProps {
  name: string
  prompt: string
  draft: ScheduleDraft
  now: number
  language: SchedulePickerProps['language']
  t: Translator
  k: RepeatableTasksCopy
  onNameChange: (next: string) => void
  onPromptChange: (next: string) => void
  onDraftChange: (next: ScheduleDraft) => void
  onSave: () => void
}

/** The composer half of the card: name, prompt, the shared schedule picker, and Save. */
export function RepeatableTasksForm({
  name,
  prompt,
  draft,
  now,
  language,
  t,
  k,
  onNameChange,
  onPromptChange,
  onDraftChange,
  onSave
}: RepeatableTasksFormProps): ReactElement {
  const blocked = !draftToSpec(draft, now).ok
  return (
    <>
      <div className="skills-row">
        <input
          className="field-control"
          value={name}
          placeholder={k.namePlaceholder}
          aria-label={k.namePlaceholder}
          onChange={(event) => onNameChange(event.target.value)}
        />
      </div>
      <div className="skills-row">
        <textarea
          className="field-textarea"
          rows={3}
          value={prompt}
          placeholder={k.promptPlaceholder}
          aria-label={k.promptPlaceholder}
          onChange={(event) => onPromptChange(event.target.value)}
        />
      </div>
      <SchedulePicker
        value={draft}
        onChange={onDraftChange}
        idPrefix="repeatable"
        now={now}
        language={language}
        t={t}
        allowNone
      >
        <button type="button" className="ghost" disabled={blocked} onClick={onSave}>
          {k.save}
        </button>
      </SchedulePicker>
      <p className="skills-status">{k.scheduleHint}</p>
    </>
  )
}

export function RepeatableTasksView(): ReactElement {
  const t = useTranslate()
  const language = useLanguage()
  const k = repeatableTasksCopy(language)
  const copy = settingsB7Copy(language)
  const [tasks, setTasks] = useState<RepeatableTaskRow[]>([])
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [draft, setDraft] = useState<ScheduleDraft>(() => defaultScheduleDraft('none'))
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
    setNotice('')
    if (name.trim() === '' || prompt.trim() === '') {
      setNotice(k.invalidInput)
      return
    }
    // Re-validate against the click time: a once time can pass between the minute tick and the click.
    const at = Date.now()
    const check = draftToSpec(draft, at)
    if (!check.ok) {
      setNow(at)
      return
    }
    try {
      const saved = await window.aster.repeatable.save({ name, prompt, schedule: check.spec })
      if (saved === null) {
        setNotice(k.saveFailed)
        return
      }
      setName('')
      setPrompt('')
      setDraft(defaultScheduleDraft('none'))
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

  return (
    <section className="skills-view" aria-label={k.title}>
      <h3>{k.title}</h3>
      <p className="skills-status">{k.hint}</p>
      <RepeatableTasksForm
        name={name}
        prompt={prompt}
        draft={draft}
        now={now}
        language={language}
        t={t}
        k={k}
        onNameChange={setName}
        onPromptChange={setPrompt}
        onDraftChange={setDraft}
        onSave={() => void submit()}
      />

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
              task.schedule === null ? k.manualOnly : localizedScheduleLabel(t, describeSpec(task.schedule))
            const nextLabel =
              task.schedule === null
                ? k.manualOnly
                : localizedScheduleLabel(t, describeNext(task.nextAt, now))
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
