import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'

import { describeAge } from './relative-time'
import { useTranslate } from './use-i18n'
import { filterSkills, saveState, sortSkills } from './skills-list'
import { usePendingAction } from './pending-action'
import { useShell } from './store'
import { SkillMarketView } from './skill-market-view'
import { SkillSchedulePicker } from './skill-schedule-picker'
import { runSavedSkill } from './skill-offer-flow'
import { NO_SCHEDULE, pickToSchedule, type SchedulePick } from '../../shared/skill-schedule'
import { offerWhy, type SuggestionOffer } from '../../shared/skill-suggestions'
import type { SiteLessonRow } from '../../shared/ipc'
import type { SkillRow } from './skills-list'

/**
 * The skills page: the one home for what exists on disk, what the agent noticed, and the market.
 *
 * It is a page, not a settings pane. A tab carries `aster://skills` and the shell draws this in the
 * rectangle the tab's view would have occupied (`shared/pages.ts`); the view is never loaded, so there
 * is nothing behind this that could disagree with it. Kaze's own page is arranged the same way, which is
 * where the shape came from: a header that holds search and the two actions, then cards rather than rows.
 *
 * The list is read from the store every time the page opens rather than cached: skills are written by the
 * agent and by other tools while the app is running, and a cached list would silently disagree with the
 * folder it describes.
 */

/** What one offer is doing: idle, writing, or judged not to be one task. */
type OfferRowState = { kind: 'idle' } | { kind: 'writing' } | { kind: 'notOne' }

/** A local calendar date for a row: `2026-12-08`, in the person's own locale. */
const dayOf = (ms: number): string => new Date(ms).toLocaleDateString()

/**
 * The glyph a skill without an icon gets: its first letter, uppercased.
 *
 * Kaze falls back to a site glyph; a skill has no site until it declares one, and a letter is the one
 * label that is always true about it. Absent rather than invented, so the tile can paint it.
 */
const initialOf = (name: string): string => (name.trim().charAt(0) || '?').toUpperCase()

/** The icon tile, shared by skill cards and offers: a picture when the file has one, a letter otherwise. */
function SkillTile({ icon, name }: { icon?: string; name: string }): ReactElement {
  if (icon !== undefined && icon !== '') {
    return (
      <img
        alt=""
        className="skills-card-icon"
        src={icon}
        onError={(event) => {
          event.currentTarget.style.display = 'none'
        }}
      />
    )
  }
  return (
    <span aria-hidden="true" className="skills-card-icon skills-card-letter">
      {initialOf(name)}
    </span>
  )
}

export function SkillsPage({ onRecord }: { onRecord: () => void }): ReactElement {
  const runningSkill = useShell((state) => state.agent.runningSkill)
  const t = useTranslate()
  const [rows, setRows] = useState<SkillRow[]>([])
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<SkillRow | null>(null)
  const [draft, setDraft] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [read, setRead] = useState(false)
  const [tab, setTab] = useState<'mine' | 'market'>('mine')
  const [reloadKey, setReloadKey] = useState(0)
  /** The skill whose delete is waiting for its second click. */
  const [confirming, setConfirming] = useState<string | null>(null)
  /** A new skill's name and draft; null when the button was not pressed. */
  const [creating, setCreating] = useState<{ name: string; draft: string } | null>(null)
  const [lessons, setLessons] = useState<SiteLessonRow[]>([])
  const [offers, setOffers] = useState<SuggestionOffer[]>(useShell.getState().suggestions.offers)
  const [offerState, setOfferState] = useState<Record<string, OfferRowState>>({})
  const [picks, setPicks] = useState<Record<string, SchedulePick>>({})
  const setSuggestionsView = useShell((state) => state.setSuggestions)

  useEffect(() => {
    let mounted = true
    void window.aster.skills
      .list()
      .then((next) => {
        if (!mounted) return
        setRows(sortSkills(next))
        setRead(true)
      })
      .catch(() => {
        if (!mounted) return
        setNotice(t('skills.readFailed'))
        setRead(true)
      })
    void window.aster.skills
      .lessons()
      .then((next) => {
        if (mounted) setLessons(next)
      })
      .catch(() => undefined)
    void window.aster.skills
      .suggestions()
      .then((view) => {
        if (mounted) setOffers(view.offers)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [reloadKey])

  // The ledger is pushed after every decision; the offers on this page follow it without a reload.
  const pushedOffers = useShell((state) => state.suggestions.offers)
  useEffect(() => {
    setOffers(pushedOffers)
  }, [pushedOffers])

  useEffect(() => {
    if (selected === null) return
    let mounted = true
    setNotice('')
    void window.aster.skills
      .read(selected.name)
      .then((content) => {
        if (!mounted) return
        setDraft(content)
        setSaved(content)
      })
      .catch(() => {
        if (mounted) setNotice(t('skills.openFailed'))
      })
    return () => {
      mounted = false
    }
  }, [selected])

  const visible = useMemo(() => filterSkills(rows, query), [rows, query])
  const state = saveState(selected, draft, saved)
  const now = Date.now()

  const [saving, runSave] = usePendingAction()
  const save = (): void => {
    if (selected === null || !state.canSave) return
    setNotice('')
    runSave(async () => {
      await window.aster.skills
        .save(selected.name, draft)
        .then((next) => {
          setSaved(draft)
          // The store tells us what it actually wrote; using its timestamp keeps the list honest.
          setRows((current) =>
            sortSkills(current.map((row) => (row.name === next.name ? { ...row, updatedAt: next.updatedAt, file: next.file } : row)))
          )
          setNotice(t('skills.saved'))
          // The file may now declare different inputs or a new description; only a re-read knows.
          setReloadKey((key) => key + 1)
        })
        .catch(() => setNotice(t('skills.saveFailed')))
    })
  }

  /** Running a skill is the composer's job: the run card is drawn in the agent panel, not here. */
  const runSkill = (name: string): void => {
    useShell.getState().requestSkillRun({ skill: name })
    useShell.getState().setAgentOpen(true)
  }

  const deleteSkill = (row: SkillRow): void => {
    setNotice('')
    void window.aster.skills
      .remove(row.name)
      .then((removed) => {
        setConfirming(null)
        if (!removed) {
          setNotice(t('skills.deleteFailed'))
          return
        }
        setRows((current) => current.filter((entry) => entry.name !== row.name))
        if (selected?.name === row.name) {
          setSelected(null)
          setDraft('')
          setSaved(null)
        }
        setNotice(t('skills.deleted', { name: row.name }))
      })
      .catch(() => {
        setConfirming(null)
        setNotice(t('skills.deleteFailed'))
      })
  }

  /**
   * Save an offer as a skill and run it once.
   *
   * The offer lives on this page and in the address bar, neither of which has a chat to write a card
   * into, so the background writer does it and the ledger answers with the saved folder. An undo toast
   * is the way back: pressing it removes the folder the offer just made.
   */
  const takeOffer = (offer: SuggestionOffer): void => {
    setNotice('')
    setOfferState((current) => ({ ...current, [offer.id]: { kind: 'writing' } }))
    const pick = picks[offer.id] ?? NO_SCHEDULE
    const schedule = pickToSchedule(pick)
    void window.aster.skills
      .offer({
        offerId: offer.id,
        text: offer.text,
        ...(offer.site === undefined ? {} : { site: offer.site }),
        count: offer.count,
        chats: offer.chats,
        ...(schedule === undefined ? {} : { schedule })
      })
      .then((result) => {
        setSuggestionsView(result.view)
        // Back to a pressable card, with the reason: nothing was written, and the same press will do.
        if (result.outcome === 'timedOut') {
          setOfferState((current) => ({ ...current, [offer.id]: { kind: 'idle' } }))
          setNotice(t('skills.offer.writeTimeout', { seconds: result.seconds }))
          return
        }
        // The writer answered and the answer was not a skill: a different sentence, because "the gateway
        // is slow" and "the model did not produce anything usable" are different news.
        if (result.outcome === 'badOutput') {
          setOfferState((current) => ({ ...current, [offer.id]: { kind: 'idle' } }))
          setNotice(t('skills.offer.writeBadOutput'))
          return
        }
        if (result.outcome === 'notOne') {
          setOfferState((current) => ({ ...current, [offer.id]: { kind: 'notOne' } }))
          return
        }
        useShell.getState().showToast(t('skills.offer.triedToast', { name: result.name }), {
          label: t('toast.undo'),
          run: () => {
            void window.aster.skills
              .remove(result.name)
              .then(() => {
                setReloadKey((key) => key + 1)
                setNotice(t('skills.offer.undone', { name: result.name }))
              })
              .catch(() => setNotice(t('skills.offer.undoFailed')))
          }
        })
        void runSavedSkill(result.name, t('runCard.prompt', { name: result.name })).catch(() => {
          setNotice(t('skills.offer.runFailed'))
        })
      })
      .catch(() => {
        setOfferState((current) => ({ ...current, [offer.id]: { kind: 'idle' } }))
        setNotice(t('skills.offer.writeFailed'))
      })
  }

  const dismissOffer = (offer: SuggestionOffer): void => {
    void window.aster.skills
      .dismissSuggestion(offer.id)
      .then((view) => {
        if (view) setSuggestionsView(view)
      })
      .catch(() => undefined)
  }

  const createSkill = (): void => {
    if (creating === null) return
    const name = creating.name.trim()
    if (name === '') {
      setNotice(t('skills.newNameRequired'))
      return
    }
    if (creating.draft.trim() === '') {
      setNotice(t('skills.emptyDraft'))
      return
    }
    setNotice('')
    void window.aster.skills
      .save(name, creating.draft)
      .then(() => {
        setCreating(null)
        setReloadKey((key) => key + 1)
        setNotice(t('skills.created', { name }))
      })
      .catch(() => setNotice(t('skills.saveFailed')))
  }

  const openFolder = (): void => {
    setNotice('')
    void window.aster.skills
      .reveal()
      .then((problem) => {
        if (problem !== '') setNotice(t('skills.openFolderFailed'))
      })
      .catch(() => setNotice(t('skills.openFolderFailed')))
  }

  return (
    // `tabIndex` is a repair hook, not a stop in the tab order: the page is where focus goes when the
    // tab it lives in never reaches the strip (`open-skills-page.ts`).
    <section aria-label={t('skills.section')} className="skills-page" tabIndex={-1}>
      <header className="skills-page-head">
        <h1 className="skills-page-title">{t('skills.pageTitle')}</h1>
        <div className="skills-page-tools">
          {tab === 'mine' ? (
            <input
              aria-label={t('skills.filter')}
              className="field-control skills-page-search"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('skills.filter')}
              value={query}
            />
          ) : null}
          <button className="skills-action" onClick={openFolder} type="button">
            {t('skills.openFolder')}
          </button>
          <button className="skills-action" onClick={onRecord} title={t('skills.page.recordHint')} type="button">
            {t('skills.page.record')}
          </button>
          <button className="skills-button primary" onClick={() => setCreating({ name: '', draft: '' })} type="button">
            {t('skills.newSkill')}
          </button>
        </div>
      </header>

      <div className="skills-tabs" role="tablist">
        <button
          aria-selected={tab === 'mine'}
          className={`skills-tab${tab === 'mine' ? ' active' : ''}`}
          onClick={() => setTab('mine')}
          role="tab"
          type="button"
        >
          {t('skills.tabMine')}
        </button>
        <button
          aria-selected={tab === 'market'}
          className={`skills-tab${tab === 'market' ? ' active' : ''}`}
          onClick={() => setTab('market')}
          role="tab"
          type="button"
        >
          {t('skills.tabMarket')}
        </button>
      </div>

      <div className="skills-page-body">
        {tab === 'market' ? <SkillMarketView onLocalChange={() => setReloadKey((key) => key + 1)} /> : null}

        {tab === 'mine' ? <>
          <section aria-label={t('skills.offer.title')} className="skills-made">
            <div className="skills-made-head">
              <h2 className="skills-made-title">{t('skills.offer.title')}</h2>
              <p className="skills-status">
                {offers.length === 0 ? t('skills.offer.learning') : t('skills.offer.description')}
              </p>
            </div>
            {offers.length > 0 ? (
              <ul className="skills-cards">
                {offers.map((offer) => {
                  const rowState = offerState[offer.id] ?? { kind: 'idle' }
                  const busy = rowState.kind === 'writing'
                  return (
                    <li className="skills-card" key={offer.id}>
                      <div className="skills-card-head">
                        <span aria-hidden="true" className="skills-card-icon skills-card-letter">✦</span>
                        <span className="skills-card-why">{offerWhy(t, offer, dayOf)}</span>
                        <button
                          aria-label={t('skills.offer.dismiss')}
                          className="skills-card-close"
                          onClick={() => dismissOffer(offer)}
                          title={t('skills.offer.dismiss')}
                          type="button"
                        >
                          ×
                        </button>
                      </div>
                      <p className="skills-card-desc" title={offer.text}>{t('skills.noticed.quote', { text: offer.text })}</p>
                      {rowState.kind === 'notOne' ? <p className="skills-status">{t('skills.noticed.notOne')}</p> : null}
                      <div className="skills-card-actions">
                        <SkillSchedulePicker
                          disabled={busy}
                          onChange={(next) => setPicks((current) => ({ ...current, [offer.id]: next }))}
                          pick={picks[offer.id] ?? NO_SCHEDULE}
                        />
                        <button className="skills-button" disabled={busy} onClick={() => takeOffer(offer)} type="button">
                          {busy ? t('skills.noticed.writing') : `▶ ${t('skills.offer.tryIt')}`}
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            ) : null}
          </section>

          {creating !== null ? (
            <div className="skills-editor">
              <input
                className="field-control"
                onChange={(event) => setCreating((current) => current === null ? null : { ...current, name: event.target.value })}
                placeholder={t('skills.newName')}
                value={creating.name}
              />
              <textarea
                className="skills-textarea"
                onChange={(event) => setCreating((current) => current === null ? null : { ...current, draft: event.target.value })}
                placeholder={t('skills.newDraft')}
                spellCheck={false}
                value={creating.draft}
              />
              <div className="skills-row">
                <button className="skills-button primary" onClick={createSkill} type="button">
                  {t('skills.save')}
                </button>
                <button className="skills-action" onClick={() => setCreating(null)} type="button">
                  {t('skills.cancel')}
                </button>
              </div>
            </div>
          ) : null}

          <section aria-label={t('skills.cardsTitle')} className="skills-owned">
            <h2 className="skills-made-title">{t('skills.cardsTitle')}</h2>
            {!read ? <p className="skills-status">{t('skills.reading')}</p> : null}
            {read && rows.length === 0 ? (
              <div className="skills-empty">
                <p>{t('skills.empty')}</p>
                <button className="skills-button" onClick={() => setTab('market')} type="button">
                  {t('skills.browseMarket')}
                </button>
              </div>
            ) : null}
            {read && rows.length > 0 && visible.length === 0 ? <p className="skills-empty">{t('skills.noMatch')}</p> : null}

            <ul className="skills-cards">
              {visible.map((row) => (
                <li className="skills-card" key={row.name}>
                  <div className="skills-card-head">
                    <SkillTile {...(row.icon === undefined ? {} : { icon: row.icon })} name={row.name} />
                    <span className="skills-card-name" title={row.name}>{row.name}</span>
                  </div>
                  {row.description === undefined || row.description === '' ? null : (
                    <p className="skills-card-desc" title={row.description}>{row.description}</p>
                  )}
                  <p className="skills-card-age">{describeAge(row.updatedAt, now, t)}</p>
                  {confirming === row.name ? (
                    <div className="skills-confirm" role="alert">
                      <span>
                        {t('skills.deleteConfirm', { name: row.name })}
                        {/* Deleting a skill that is running right now stops that run; saying so before
                            the click is the difference between a surprise and a decision. */}
                        {runningSkill === row.name ? ` ${t('skills.deleteRunning')}` : ''}
                      </span>
                      <div className="skills-confirm-actions">
                        <button className="skills-action danger" onClick={() => deleteSkill(row)} type="button">
                          {t('skills.deleteYes')}
                        </button>
                        <button className="skills-action" onClick={() => setConfirming(null)} type="button">
                          {t('skills.cancel')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="skills-card-actions">
                      <button className="skills-button" onClick={() => runSkill(row.name)} type="button">
                        {`▶ ${t('skills.run')}`}
                      </button>
                      <button className="skills-action" onClick={() => setSelected(row)} type="button">
                        {t('skills.edit')}
                      </button>
                      <button className="skills-action danger" onClick={() => setConfirming(row.name)} type="button">
                        {t('skills.delete')}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>

          {selected !== null ? (
            <div className="skills-editor">
              <div className="skills-editor-head">
                <span className="skills-path">{selected.file}</span>
                <button className="skills-action" onClick={() => setSelected(null)} type="button">
                  {t('skills.page.closeEditor')}
                </button>
              </div>
              <textarea
                className="skills-textarea"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                spellCheck={false}
              />
              <div className="skills-row">
                <button type="button" className="skills-button primary" disabled={!state.canSave || saving} onClick={save}>
                  {t('skills.save')}
                </button>
                <span className="skills-status">
                  {state.canSave
                    ? ''
                    : state.reason === 'unchanged'
                      ? t('skills.unchanged')
                      : state.reason === 'empty'
                        ? t('skills.emptyDraft')
                        : ''}
                </span>
              </div>
            </div>
          ) : null}

          {lessons.length > 0 ? (
            <section className="skills-lessons" aria-label={t('skills.sitesTitle')}>
              <h2 className="skills-made-title">{t('skills.sitesTitle')}</h2>
              <ul className="skills-list">
                {lessons.map((lesson) => (
                  <li className="skills-list-item" key={lesson.name}>
                    <button className="skills-item" onClick={() => {
                      const row = rows.find((entry) => entry.name === lesson.name)
                      if (row !== undefined) setSelected(row)
                    }} type="button">
                      <span className="skills-name">{t('skills.lessonTitle', { host: lesson.host })}</span>
                      <span className="skills-age">
                        {t('skills.lessonRuns', { count: lesson.runs })} · {dayOf(lesson.updatedAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {notice !== '' ? <p className="skills-status">{notice}</p> : null}
        </> : null}
      </div>
    </section>
  )
}
