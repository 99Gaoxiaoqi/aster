/**
 * The record control on the agent panel: start, stop, review, save.
 *
 * It lives beside the agent because that is where "do this again later" is decided - the person is
 * watching the agent work, and the moment they want the run repeated is the moment it finished.
 *
 * Everything it draws is a catalogue key; the state machine is in `skill-recording.ts` so it can be
 * tested without a window. The channel is `aster:skill:record`, exposed by the preload as
 * `window.aster.skill` and typed by the IPC contract: the local interface and the cast it needed are
 * gone, so a renamed bridge member is a compile error rather than a runtime `undefined`.
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { applySkillEvent, canSave, controlsFor, IDLE, renderSteps, type RecordingState } from './skill-recording'
import { usePendingAction } from './pending-action'
import { useTranslate } from './use-i18n'

export function SkillRecorderPanel({ available }: { available: boolean }): ReactElement | null {
  const t = useTranslate()
  const [state, setState] = useState<RecordingState>(IDLE)
  const [steps, setSteps] = useState<unknown[]>([])
  const [notice, setNotice] = useState('')
  const [name, setName] = useState('')

  // The panel can mount in the middle of a recording. Reading the session on mount is what makes it show
  // the real count instead of `0 steps` while main is already recording.
  useEffect(() => {
    let cancelled = false
    void window.aster.skill.record({ op: 'state' }).then((answer) => {
      if (cancelled) return
      setSteps(answer.steps)
      const count = answer.steps.length
      setState(
        answer.recording
          ? { status: 'recording', count }
          : count > 0
            ? { status: 'review', count }
            : IDLE
      )
    }).catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const unsubscribe = window.aster.onEvent((event) => {
      setState((current) => applySkillEvent(current, event as unknown))
    })
    return unsubscribe
  }, [])

  const controls = controlsFor(state)
  const [pending, runPending] = usePendingAction()

  // Recording is offered after there is a run worth repeating. Before the first message there is
  // nothing to record, so the control is not on screen - but the feature is not invisible either: one
  // grey sentence says where it will appear, which is the difference between "hidden" and "missing".
  // A recording that is already running stays visible even after the transcript is cleared, because
  // hiding a running recorder would lose the stop button.
  if (!available && state.status === 'idle' && notice === '') {
    return <span className="recorder-hint">{t('skill.idleHint')}</span>
  }

  const send = (op: 'start' | 'stop' | 'cancel'): void => {
    runPending(async () => {
      try {
        const answer = await window.aster.skill.record({ op })
        setSteps(answer.steps)
        setState(
          op === 'cancel'
            ? IDLE
            : answer.recording
              ? { status: 'recording', count: answer.steps.length }
              : { status: 'review', count: answer.steps.length }
        )
        if (op === 'start') setNotice('')
      } catch {
        setNotice(t('skill.failed'))
      }
    })
  }

  const save = (): void => {
    const count = state.count
    // Nothing is written either way, but a button that silently does nothing is the one outcome a person
    // cannot read: say which of the two stopped it. (The button is also disabled in this state, and the
    // reason shows there - this path stays for anything that reaches the handler another way.)
    if (!canSave(state) || name.trim() === '') {
      setNotice(count === 0 ? t('skill.nothingToSave') : t('skill.nameRequired'))
      return
    }
    setState({ status: 'saving', count })
    runPending(async () => {
      try {
        const rendered = renderSteps(name.trim(), steps)
        const saved = await window.aster.skills.save(name.trim(), rendered)
        // Main refuses a file whose replay block is empty; the panel says which of the two happened
        // rather than showing "saved" for a write that did not happen.
        if (saved === null) {
          setNotice(t('skill.nothingToSave'))
          setState({ status: 'review', count })
          return
        }
        setNotice(t('skill.saved'))
        setState(IDLE)
        setSteps([])
      } catch {
        setNotice(t('skill.nothingToSave'))
        setState({ status: 'review', count })
      }
    })
  }

  return (
    <div className="recorder" role="group" aria-label={t('skill.section')}>
      <span className="recorder-status">{t(controls.status.key, controls.status.params)}</span>
      {controls.primary.op === 'start' && state.status === 'review' ? (
        <button
          type="button"
          className="tool-button"
          data-disabled-reason={
            state.count === 0 ? t('skill.nothingToSave') : name.trim() === '' ? t('skill.nameRequired') : undefined
          }
          disabled={pending || name.trim() === '' || state.count === 0}
          onClick={save}
        >
          {t('skill.save')}
        </button>
      ) : (
        <button
          type="button"
          className="tool-button"
          disabled={pending || state.status === 'saving'}
          onClick={() => send(controls.primary.op)}
        >
          {t(controls.primary.key)}
        </button>
      )}
      {controls.secondary ? (
        <button type="button" className="tool-button" disabled={pending} onClick={() => send('cancel')}>
          {t(controls.secondary.key)}
        </button>
      ) : null}

      {state.status === 'review' ? (
        <input
          className="recorder-input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('skill.namePrompt')}
        />
      ) : null}

      {notice ? <span className="recorder-note">{notice}</span> : null}
    </div>
  )
}
