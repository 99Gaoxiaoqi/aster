import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useTranslate } from './use-i18n'
import type { TranslateSettings as TranslatePreferences } from '../../shared/types'
import { normalizeSites, siteKey } from '../../shared/inpage-translate'

/**
 * Page translation's preferences: how a translation is drawn, and which sites it applies to by itself.
 *
 * The lists are edited here because a site rule is a decision that outlives the page that produced
 * it. The page's own commands ("this site, always") write the same store, so the pane shows both:
 * every write answers with what was saved, and the fields render that answer rather than the value
 * that was typed.
 */
export function TranslateSettings(): ReactElement {
  const t = useTranslate()
  const [prefs, setPrefs] = useState<TranslatePreferences | null>(null)
  const [draft, setDraft] = useState('')
  const [target, setTarget] = useState<'always' | 'never'>('always')

  useEffect(() => {
    let mounted = true
    void window.aster.translate
      .settings()
      .then((saved) => {
        if (mounted) setPrefs(saved)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [])

  const save = (patch: Partial<TranslatePreferences>): void => {
    void window.aster.translate
      .write(patch)
      .then((saved) => {
        if (saved !== null) setPrefs(saved)
      })
      .catch(() => undefined)
  }

  const add = (): void => {
    const site = siteKey(draft)
    if (site === '' || prefs === null) return
    save({
      always:
        target === 'always'
          ? normalizeSites([...prefs.always, site])
          : prefs.always.filter((entry) => entry !== site),
      never:
        target === 'never'
          ? normalizeSites([...prefs.never, site])
          : prefs.never.filter((entry) => entry !== site)
    })
    setDraft('')
  }

  if (prefs === null) return <p className="hint">{t('settings.translateLoading')}</p>

  const list = (rule: 'always' | 'never'): ReactElement => {
    const sites = rule === 'always' ? prefs.always : prefs.never
    return (
      <div className="field-block">
        <h3>{rule === 'always' ? t('settings.translateAlways') : t('settings.translateNever')}</h3>
        <p className="hint">{rule === 'always' ? t('settings.translateAlwaysHint') : t('settings.translateNeverHint')}</p>
        {sites.length === 0 ? (
          <p className="hint">{t('settings.translateNoSites')}</p>
        ) : (
          <ul className="skills-list">
            {sites.map((site) => (
              <li key={site}>
                <div className="skills-row">
                  <span className="skills-name">{site}</span>
                  <button
                    className="skills-button"
                    onClick={() =>
                      save(
                        rule === 'always'
                          ? { always: sites.filter((entry) => entry !== site) }
                          : { never: sites.filter((entry) => entry !== site) }
                      )
                    }
                    type="button"
                  >
                    {t('settings.restoreSite')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  return (
    <>
      <label className="field">
        <span>{t('settings.translateDisplay')}</span>
        <select
          aria-label={t('settings.translateDisplay')}
          onChange={(event) => save({ display: event.target.value === 'replace' ? 'replace' : 'bilingual' })}
          value={prefs.display}
        >
          <option value="bilingual">{t('settings.translateBilingual')}</option>
          <option value="replace">{t('settings.translateReplace')}</option>
        </select>
        <small>{t('settings.translateDisplayHint')}</small>
      </label>

      <div className="field-block">
        <h3>{t('settings.translateSites')}</h3>
        <p className="hint">{t('settings.translateSitesHint')}</p>
        <div className="skills-row">
          <input
            aria-label={t('settings.translateSitePlaceholder')}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') add()
            }}
            placeholder={t('settings.translateSitePlaceholder')}
            type="text"
            value={draft}
          />
          <select
            aria-label={t('settings.translateRule')}
            onChange={(event) => setTarget(event.target.value === 'never' ? 'never' : 'always')}
            value={target}
          >
            <option value="always">{t('settings.translateAlways')}</option>
            <option value="never">{t('settings.translateNever')}</option>
          </select>
          <button className="skills-button" disabled={siteKey(draft) === ''} onClick={add} type="button">
            {t('settings.translateAdd')}
          </button>
        </div>
      </div>

      {list('always')}
      {list('never')}
    </>
  )
}
