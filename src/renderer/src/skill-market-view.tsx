import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'

import { useTranslate } from './use-i18n'
import { usePendingAction } from './pending-action'
import { marketMatches, type MarketEntry, type MarketView } from '../../shared/skill-market'

/**
 * The market tab: the publisher's list, the local state of each entry, and the one setting that opens it.
 *
 * The state is read from main every time the tab is shown, not cached here: a fetch, an add or an update
 * happens in main and the answer is already the truth. The tab's own memory is only the search box, the
 * URL being typed, and which entry is waiting for "overwrite my edited copy?".
 */
export function SkillMarketView({ onLocalChange }: { onLocalChange: () => void }): ReactElement {
  const t = useTranslate()
  const [view, setView] = useState<MarketView | null>(null)
  const [query, setQuery] = useState('')
  const [url, setUrl] = useState('')
  const [savedUrl, setSavedUrl] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [loading, runLoad] = usePendingAction()

  const apply = (next: MarketView | null): void => {
    if (next === null) return
    setView(next)
    setUrl(next.url)
    setSavedUrl(next.url)
  }

  useEffect(() => {
    let mounted = true
    void window.aster.settings
      .skills()
      .then((settings) => {
        if (!mounted) return
        setUrl(settings.skillsMarketUrl)
        setSavedUrl(settings.skillsMarketUrl)
      })
      .catch(() => undefined)
    void window.aster.skills.market().then((next) => {
      if (!mounted) return
      setView(next)
    }).catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [])

  const refresh = (): void => {
    setNotice('')
    runLoad(async () => {
      try {
        apply(await window.aster.skills.marketRefresh())
      } catch {
        setNotice(t('skills.market.fetchFailed'))
      }
    })
  }

  const saveUrl = (): void => {
    setNotice('')
    runLoad(async () => {
      try {
        await window.aster.settings.writeSkills({ skillsMarketUrl: url })
        const next = await window.aster.skills.marketRefresh()
        apply(next)
        if (next.error !== null) setNotice(t('skills.market.stale', { detail: next.error }))
      } catch {
        setNotice(t('skills.market.saveFailed'))
      }
    })
  }

  const add = (entry: MarketEntry): void => {
    setNotice('')
    setBusyId(entry.id)
    void window.aster.skills
      .marketAdd(entry.id)
      .then((answer) => {
        apply(answer.view)
        if (answer.result.ok) {
          onLocalChange()
          setNotice(t('skills.market.added', { name: entry.name }))
        } else {
          setNotice(wordForState(answer.result.state, t))
        }
      })
      .catch(() => setNotice(t('skills.market.addFailed')))
      .finally(() => setBusyId(null))
  }

  const update = (entry: MarketEntry, force: boolean): void => {
    setNotice('')
    setBusyId(entry.id)
    void window.aster.skills
      .marketUpdate(entry.id, force)
      .then((answer) => {
        apply(answer.view)
        if (answer.result.state === 'confirm' && !force) {
          setConfirmId(entry.id)
          return
        }
        setConfirmId(null)
        if (answer.result.ok) {
          onLocalChange()
          setNotice(t('skills.market.updated', { name: entry.name }))
        } else {
          setNotice(answer.result.reason ?? wordForState(answer.result.state, t))
        }
      })
      .catch(() => setNotice(t('skills.market.updateFailed')))
      .finally(() => setBusyId(null))
  }

  const entries = useMemo(() => {
    if (view === null) return []
    return view.entries.filter((entry) => marketMatches(entry, query))
  }, [view, query])

  const fetched = view?.fetchedAt == null ? '' : t('skills.market.fetchedAt', { when: new Date(view.fetchedAt).toLocaleString() })

  return (
    <div className="skills-market">
      <div className="skills-row skills-market-url">
        <label className="skills-market-field">
          <span>{t('skills.market.urlLabel')}</span>
          <input
            className="field-control"
            onChange={(event) => setUrl(event.target.value)}
            placeholder={t('skills.market.urlPlaceholder')}
            spellCheck={false}
            value={url}
          />
        </label>
        <button
          className="skills-button"
          disabled={loading || url.trim() === savedUrl.trim()}
          onClick={saveUrl}
          type="button"
        >
          {t('skills.market.saveUrl')}
        </button>
      </div>
      <p className="skills-status">{t('skills.market.urlHint')}</p>

      {view !== null && view.enabled ? (
        <>
          <div className="skills-row">
            <input
              className="field-control"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('skills.market.filter')}
              value={query}
            />
            <button className="skills-button" disabled={loading} onClick={refresh} type="button">
              {loading ? t('skills.market.fetching') : t('skills.market.refresh')}
            </button>
          </div>
          <p className="skills-status">
            {fetched}
            {view.error !== null ? (
              <>
                {' '}
                <span className="skills-market-error">{t('skills.market.stale', { detail: view.error })}</span>
              </>
            ) : null}
          </p>
          {view.problems.length > 0 ? (
            <p className="skills-status">{t('skills.market.problems', { count: view.problems.length })}</p>
          ) : null}
          {view.entries.length === 0 ? (
            <p className="skills-empty">{t('skills.market.empty')}</p>
          ) : entries.length === 0 ? (
            <p className="skills-empty">{t('skills.market.noMatch')}</p>
          ) : (
            <ul className="skills-list">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <div className="skills-market-row">
                    {entry.icon !== undefined ? (
                      <img alt="" className="skills-market-icon" src={entry.icon} />
                    ) : (
                      <span aria-hidden="true" className="skills-market-icon skills-market-letter">
                        {entry.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <div className="skills-market-body">
                      <div className="skills-market-title">
                        <span className="skills-name">{entry.name}</span>
                        <span className="skills-market-version">
                          {entry.version === '' ? '' : `v${entry.version}`}
                        </span>
                      </div>
                      {entry.description !== '' ? <p className="skills-market-desc">{entry.description}</p> : null}
                      <div className="skills-market-meta">
                        {entry.sites.length > 0 ? <span>{entry.sites.join(', ')}</span> : null}
                        {entry.source !== undefined ? (
                          <a href={entry.source} rel="noreferrer" target="_blank">
                            {t('skills.market.source')}
                          </a>
                        ) : null}
                      </div>
                      {confirmId === entry.id ? (
                        <div className="skills-market-actions">
                          <span className="skills-status">{t('skills.market.confirmHint')}</span>
                          <button
                            className="skills-button"
                            disabled={busyId === entry.id}
                            onClick={() => update(entry, true)}
                            type="button"
                          >
                            {t('skills.market.overwrite')}
                          </button>
                          <button className="skills-button" onClick={() => setConfirmId(null)} type="button">
                            {t('skills.market.cancel')}
                          </button>
                        </div>
                      ) : (
                        <div className="skills-market-actions">
                          {entry.state === 'add' ? (
                            <button
                              className="skills-button"
                              disabled={busyId === entry.id}
                              onClick={() => add(entry)}
                              type="button"
                            >
                              {t('skills.market.add')}
                            </button>
                          ) : entry.state === 'added' ? (
                            <span className="skills-status">{t('skills.market.addedLabel')}</span>
                          ) : (
                            <button
                              className="skills-button"
                              disabled={busyId === entry.id}
                              onClick={() => update(entry, false)}
                              type="button"
                            >
                              {entry.state === 'confirm' ? t('skills.market.reviewUpdate') : t('skills.market.update')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="skills-empty">{t('skills.market.disabled')}</p>
      )}

      {notice !== '' ? <p className="skills-status">{notice}</p> : null}
    </div>
  )
}

/** The reason a mutation returned, in the interface language. */
const wordForState = (
  state: 'added' | 'update' | 'confirm' | 'missing' | 'done',
  t: (key: string, params?: Record<string, string | number>) => string
): string =>
  state === 'missing'
    ? t('skills.market.missing')
    : state === 'confirm'
      ? t('skills.market.confirmHint')
      : t('skills.market.noChange')
