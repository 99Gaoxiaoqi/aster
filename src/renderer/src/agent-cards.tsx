/**
 * The cards that hang under a reply: the tabs a run opened, a skill asking a question, a skill that was saved,
 * and the offer to keep the run tabs.
 *
 * They were the tail of agent-panel.tsx, which meant the one card that is about to grow (the asking card) sat
 * 1,500 lines from the top of the file that a person has to search. Each of them takes props and calls one
 * IPC method; the only thing they shared with the panel was a one-line date formatter, which moved with them.
 */
import React, { useState } from 'react'
import type { AgentMessage, AgentState } from '../../shared/types'
import { offerWhy, type SkillSuggestionsView, type SuggestionOffer } from '../../shared/skill-suggestions'
import { NO_SCHEDULE, pickToSchedule, type SchedulePick } from '../../shared/skill-schedule'
import { saveOutcome } from '../../shared/skill-offer'
import { runSavedSkill } from './skill-offer-flow'
import { SkillSchedulePicker } from './skill-schedule-picker'
import { useShell } from './store'
import { useTranslate } from './use-i18n'
/** A local calendar date for a sentence: the person's own locale, never a fixed `MM/DD`. */
const dayOf = (ms: number): string => new Date(ms).toLocaleDateString()

/** A skill-save question: one point only the person can settle, with the answer the assistant suggests. */
/**
 * Under a reply: the tabs its run opened, as one decision. The count is read from the live tab list, so
 * a tab closed by hand disappears from the offer instead of leaving a number that promises more.
 */
export function RunTabsOffer({ replyId, count }: { replyId: string; count: number }): React.ReactElement {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const answer = (channel: 'close' | 'keep'): void => {
    if (busy) return
    setBusy(true)
    if (channel === 'keep') {
      void window.aster.agent.keepRunTabs(replyId).catch(() => undefined).finally(() => setBusy(false))
      return
    }
    void window.aster.agent
      .closeRunTabs(replyId)
      .then((result) => {
        if (result.closed === 0) return
        const shell = useShell.getState()
        shell.showToast(t('runTabs.closed', { count: result.closed }), {
          label: t('toast.undo'),
          run: async () => {
            for (const item of result.restorable) {
              await window.aster.tabs.create({ url: item.url, active: false }).catch(() => undefined)
            }
          }
        })
      })
      .catch(() => useShell.getState().showToast(t('runTabs.failed')))
      .finally(() => setBusy(false))
  }
  return (
    <div className="run-tabs-offer">
      <button disabled={busy} onClick={() => answer('close')} type="button">
        {t('runTabs.close', { count })}
      </button>
      <button disabled={busy} onClick={() => answer('keep')} type="button">
        {t('runTabs.keep')}
      </button>
    </div>
  )
}

export function SkillQuestionCard({
  message,
  enter,
  onState,
  onError
}: {
  message: AgentMessage
  /** True only for a message appended after this transcript was on screen; see message-arrival.ts. */
  enter: boolean
  onState: (state: AgentState | null) => void
  onError: (text: string) => void
}) {
  const t = useTranslate()
  const raw = message.result
  const fields = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const question = typeof fields.question === 'string' ? fields.question : ''
  const suggested = typeof fields.suggested === 'string' ? fields.suggested : ''
  const [answer, setAnswer] = useState(suggested)
  const [busy, setBusy] = useState(false)
  return (
    <article className={`message assistant skill-card${enter ? ' message-enter' : ''}`}>
      <div className="message-body">
        <p className="skill-card-title">{t('suggestions.questionIntro')}</p>
        <p>{question}</p>
        {suggested !== '' ? (
          <button className="welcome-chip" onClick={() => setAnswer(suggested)} type="button">
            {t('suggestions.useSuggested')}: {suggested}
          </button>
        ) : null}
        <div className="skill-card-answer">
          <input
            onChange={(event) => setAnswer(event.target.value)}
            placeholder={t('suggestions.answerPlaceholder')}
            value={answer}
          />
          <button
            className="skills-button"
            disabled={busy || answer.trim() === ''}
            onClick={() => {
              setBusy(true)
              void window.aster.skills
                .answerSkill({ messageId: message.id, answer: answer.trim() })
                .then((state) => {
                  if (state) onState(state)
                })
                .catch(() => onError(t('suggestions.saveFailed')))
                .finally(() => setBusy(false))
            }}
            type="button"
          >
            {t('skills.save')}
          </button>
        </div>
      </div>
    </article>
  )
}

/** A saved skill, in the conversation: what was written, with Edit and Undo. */
export function SkillSavedCard({
  message,
  enter,
  onState,
  onError
}: {
  message: AgentMessage
  /** True only for a message appended after this transcript was on screen; see message-arrival.ts. */
  enter: boolean
  onState: (state: AgentState | null) => void
  onError: (text: string) => void
}) {
  const t = useTranslate()
  const raw = message.result
  const fields = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const name = typeof fields.name === 'string' ? fields.name : ''
  const content = typeof fields.content === 'string' ? fields.content : ''
  const previous = typeof fields.previous === 'string' ? fields.previous : null
  const action = fields.action === 'updated' ? 'updated' : 'created'
  const explanation = typeof fields.explanation === 'string' ? fields.explanation : ''
  // A save that had to pick another folder says so: the name above is not the one that was asked for, and
  // "why is it -2" is exactly the question a person would otherwise carry to the folder.
  const renamed = fields.renamedFrom === true
  const undone = fields.undone === true
  const edited = fields.edited === true
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(content)
  const [busy, setBusy] = useState(false)
  return (
    <article className={`message assistant skill-card${enter ? ' message-enter' : ''}`}>
      <div className="message-body">
        <p className="skill-card-title">
          {action === 'updated' ? t('suggestions.skillUpdated') : t('suggestions.skillSaved')} · <strong>{name}</strong>
          {undone ? <span className="skills-status"> · {t('suggestions.undone')}</span> : null}
        </p>
        {renamed ? <p>{t('suggestions.skillRenamed', { name })}</p> : null}
        {explanation !== '' ? <p>{explanation}</p> : null}
        {editing ? (
          <>
            <textarea
              className="skills-textarea"
              onChange={(event) => setDraft(event.target.value)}
              spellCheck={false}
              value={draft}
            />
            <div className="skill-card-answer">
              <button
                className="skills-button"
                disabled={busy || draft.trim() === ''}
                onClick={() => {
                  setBusy(true)
                  void window.aster.skills
                    .editSkill({ messageId: message.id, content: draft })
                    .then((state) => {
                      if (state) onState(state)
                      setEditing(false)
                    })
                    .catch(() => onError(t('suggestions.editFailed')))
                    .finally(() => setBusy(false))
                }}
                type="button"
              >
                {t('skills.save')}
              </button>
              <button className="skills-button" onClick={() => { setDraft(content); setEditing(false) }} type="button">
                {t('skills.market.cancel')}
              </button>
            </div>
          </>
        ) : (
          <div className="skill-card-actions">
            <button className="skills-button" disabled={undone} onClick={() => setEditing(true)} type="button">
              {t('suggestions.edit')}
            </button>
            <button
              className="skills-button"
              disabled={busy || undone}
              onClick={() => {
                setBusy(true)
                void window.aster.skills
                  .undoSkill(message.id)
                  .then((state) => {
                    if (state) onState(state)
                  })
                  .catch(() => onError(t('suggestions.undoFailed')))
                  .finally(() => setBusy(false))
              }}
              type="button"
            >
              {t('suggestions.undo')}
            </button>
            {edited ? <span className="skills-status">{t('suggestions.editSaved')}</span> : null}
          </div>
        )}
        {previous === null && !undone ? <span className="skills-status">{t('skills.market.addedLabel')}</span> : null}
      </div>
    </article>
  )
}

/** The offer under a reply: what was noticed, save it, or not. */
export function ReplyOfferCard({
  offer,
  chatId,
  onState,
  onDismiss,
  onError
}: {
  offer: SuggestionOffer
  chatId: string
  onState: (state: AgentState | null) => void
  onDismiss: (view: SkillSuggestionsView | null) => void
  onError: (text: string) => void
}) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState<SchedulePick>(NO_SCHEDULE)
  /**
   * Write the skill, and (for Try) run it once.
   *
   * The card is the one place where the saved skill's own card exists, so Undo stays there: a toast that
   * deleted the file would be wrong when the writer updated an existing skill, and the saved card already
   * knows which of the two it did.
   */
  const take = (tried: boolean): void => {
    setBusy(true)
    const schedule = pickToSchedule(pick)
    void window.aster.skills
      .saveFromChat({ offerId: offer.id, chatId, ...(schedule === undefined ? {} : { schedule }) })
      .then((state) => {
        if (state) onState(state)
        if (!tried) return
        const outcome = saveOutcome(state)
        if (outcome.kind === 'saved') {
          void runSavedSkill(outcome.name, t('runCard.prompt', { name: outcome.name })).catch(() => {
            onError(t('skills.offer.runFailed'))
          })
        }
      })
      .catch(() => onError(t('suggestions.saveFailed')))
      .finally(() => setBusy(false))
  }
  return (
    <div className="reply-offer">
      <span className="reply-offer-why">{offerWhy(t, offer, dayOf)}</span>
      <span className="reply-offer-text" title={offer.text}>{t('skills.noticed.quote', { text: offer.text })}</span>
      <SkillSchedulePicker disabled={busy} onChange={setPick} pick={pick} />
      <button className="skills-button" disabled={busy} onClick={() => take(true)} type="button">
        {t('skills.offer.tryIt')}
      </button>
      <button className="skills-action" disabled={busy} onClick={() => take(false)} type="button">
        {t('skills.offer.save')}
      </button>
      <button
        className="skills-action"
        onClick={() => {
          void window.aster.skills.dismissSuggestion(offer.id).then((view) => onDismiss(view)).catch(() => undefined)
        }}
        type="button"
      >
        {t('skills.offer.dismiss')}
      </button>
    </div>
  )
}

