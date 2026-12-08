/**
 * The run card: the composer's form for a skill that needs inputs.
 *
 * It is drawn above the message field rather than as a message in the transcript. The transcript is
 * what was said; this is what has not been run yet, and it has to stay reachable while the person
 * fills it. Once started, the same card is the run's status and result, so there is one place to look
 * and one cancel button, which uses the agent's existing stop instead of a second cancellation path.
 */
import type { ReactElement } from 'react'

import type { SkillInputSpec } from '../../shared/skill-file'
import { missingRequiredInputs, runInFlight, type SkillRunEvent, type SkillRunState } from '../../shared/skill-run'
import { stoppedBodyKey, stoppedCopyKey } from './stopped-copy'
import { useTranslate } from './use-i18n'

/** One declared field, drawn by its type. Unknown types were already chosen as `text` when parsed. */
function InputField({
  input,
  value,
  disabled,
  onChange
}: {
  input: SkillInputSpec
  value: string
  disabled: boolean
  onChange: (value: string) => void
}): ReactElement {
  const t = useTranslate()
  const label = input.label ?? input.name
  const placeholder = input.placeholder ?? input.example ?? ''
  const type = input.type ?? 'text'
  const common = {
    'aria-label': label,
    disabled,
    placeholder,
    value,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value)
  }
  return (
    <label className="run-card-field">
      <span className="run-card-label">
        {label}
        {input.required === true ? <span className="run-card-required" title={t('runCard.required')}> *</span> : null}
      </span>
      {type === 'multiline' ? (
        <textarea {...common} rows={3} spellCheck={false} />
      ) : (
        <input {...common} type={type === 'number' ? 'number' : type === 'url' ? 'url' : 'text'} />
      )}
      {input.description !== undefined && input.description !== '' ? (
        <span className="run-card-description">{input.description}</span>
      ) : null}
    </label>
  )
}

export function SkillRunCard({
  run,
  dispatch,
  onRun,
  onCancel,
  onClose,
  disabledReason
}: {
  run: SkillRunState
  dispatch: (event: SkillRunEvent) => void
  onRun: () => void
  /** Stop during a run, or close while collecting. */
  onCancel: () => void
  /** Close a finished card. Never offered mid-run: that would hide a run with no way back to it. */
  onClose: () => void
  /** Why Run is unavailable right now, when it is. */
  disabledReason?: string | undefined
}): ReactElement {
  const t = useTranslate()
  const collecting = run.phase === 'collecting'
  const missing = collecting ? missingRequiredInputs(run.inputs, run.values) : []
  const inFlight = runInFlight(run.phase)
  // A stop is worded by why it happened: the card said "cancelled" for a run whose skill was deleted,
  // which reads as "the person changed their mind" and was true of neither of the two removal cases.
  const cancelledKey = stoppedCopyKey(run.stopReason)
  // Which of the two sentences the card shows is a decision about the reason, so it is asked for rather than
  // written here: a `=== 'skill-removed-requested'` in this file would be the second copy of the mapping.
  const cancelledBodyKey = stoppedBodyKey(run.stopReason)

  return (
    <section aria-label={t('runCard.title', { name: run.skill })} className={`run-card run-card-${run.phase}`}>
      <header className="run-card-head">
        <div>
          <p className="run-card-title">{t('runCard.title', { name: run.skill })}</p>
          {run.description !== '' ? <p className="run-card-description">{run.description}</p> : null}
        </div>
        <span className="run-card-phase" role="status">
          {run.phase === 'running'
            ? t('runCard.running')
            : run.phase === 'cancelling'
              ? t('runCard.stopping')
              : run.phase === 'done'
                ? t('runCard.done')
                : run.phase === 'failed'
                  ? t('runCard.failed')
                  : run.phase === 'cancelled'
                    ? t(cancelledKey)
                    : t('runCard.collecting')}
        </span>
      </header>

      {collecting ? (
        <div className="run-card-fields">
          {run.inputs.map((input) => (
            <InputField
              disabled={false}
              input={input}
              key={input.name}
              onChange={(value) => dispatch({ type: 'value', name: input.name, value })}
              value={run.values[input.name] ?? ''}
            />
          ))}
          {missing.length > 0 ? (
            <p className="run-card-missing">{t('runCard.missing', { fields: missing.join(', ') })}</p>
          ) : null}
        </div>
      ) : null}

      {run.phase === 'done' ? (
        <div className="run-card-result">
          <p className="run-card-result-text">{run.result === '' ? t('runCard.noResult') : run.result}</p>
        </div>
      ) : null}
      {run.phase === 'failed' ? (
        <p className="run-card-result run-card-error">{run.error === '' ? t('runCard.startFailed') : run.error}</p>
      ) : null}
      {run.phase === 'cancelled' && cancelledBodyKey !== null ? (
        <p className="run-card-result">{t(cancelledBodyKey)}</p>
      ) : null}

      <div className="run-card-actions">
        {collecting ? (
          <>
            <button
              className="skills-button primary"
              data-disabled-reason={disabledReason}
              disabled={missing.length > 0 || disabledReason !== undefined}
              onClick={onRun}
              type="button"
            >
              {t('runCard.run')}
            </button>
            <button className="skills-button" onClick={onCancel} type="button">
              {t('runCard.dismiss')}
            </button>
          </>
        ) : null}
        {inFlight ? (
          <button className="skills-button" disabled={run.phase === 'cancelling'} onClick={onCancel} type="button">
            {run.phase === 'cancelling' ? t('runCard.stopping') : t('runCard.stop')}
          </button>
        ) : null}
        {!collecting && !inFlight ? (
          <button className="skills-button" onClick={onClose} type="button">
            {t('runCard.close')}
          </button>
        ) : null}
      </div>
    </section>
  )
}
