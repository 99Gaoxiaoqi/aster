import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { currentLanguage, useTranslate } from './use-i18n'
import type { SignInRow, SignInState } from '../../shared/signins'

const formatTime = (value: number | null): string =>
  value === null
    ? '—'
    : new Intl.DateTimeFormat(currentLanguage() === 'en' ? 'en' : 'zh-CN', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }).format(new Date(value))

const stateKey = (state: SignInState): string =>
  state === 'signedIn'
    ? 'settings.signinsSignedIn'
    : state === 'expiring'
      ? 'settings.signinsExpiring'
      : state === 'signedOut'
        ? 'settings.signinsSignedOut'
        : 'settings.signinsUnknown'

/**
 * The sign-in list: which sites still know you, when each was last confirmed, and when its sign-in
 * ends. The rows are main's answer, refreshed by a push after every scan; nothing here infers a
 * state locally, because the evidence lives in the cookie store this process cannot see.
 */
export function SignInsSettings(): ReactElement {
  const t = useTranslate()
  const [rows, setRows] = useState<SignInRow[] | null>(null)
  const [draft, setDraft] = useState('')

  useEffect(() => {
    let mounted = true
    void window.aster.signins
      .list()
      .then((saved) => {
        if (mounted) setRows(saved)
      })
      .catch(() => undefined)
    const off = window.aster.onEvent((event) => {
      if (event.type === 'signins') setRows(event.rows)
    })
    return () => {
      mounted = false
      off()
    }
  }, [])

  const adopt = (next: SignInRow[]): void => setRows(next)

  if (rows === null) return <p className="hint">{t('settings.signinsLoading')}</p>

  return (
    <>
      <div className="field-block">
        <h3>{t('settings.signinsTitle')}</h3>
        <p className="hint">{t('settings.signinsHint')}</p>
        <div className="skills-row">
          <input
            aria-label={t('settings.signinsPlaceholder')}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || draft.trim() === '') return
              void window.aster.signins.add({ url: draft }).then(adopt).catch(() => undefined)
              setDraft('')
            }}
            placeholder={t('settings.signinsPlaceholder')}
            type="text"
            value={draft}
          />
          <button
            className="skills-button"
            disabled={draft.trim() === ''}
            onClick={() => {
              if (draft.trim() === '') return
              void window.aster.signins.add({ url: draft }).then(adopt).catch(() => undefined)
              setDraft('')
            }}
            type="button"
          >
            {t('settings.signinsAdd')}
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="hint">{t('settings.signinsEmpty')}</p>
      ) : (
        <ul className="skills-list">
          {rows.map((row) => (
            <li key={row.site}>
              <div className="skills-list-item">
                <div className="skills-row">
                  <span className="skills-name">{row.site}</span>
                  <span className="hint">{t(stateKey(row.state))}</span>
                </div>
                <div className="hint">
                  {row.who === null ? row.title : `${row.who} · ${row.title}`}
                </div>
                <div className="hint">
                  {t('settings.signinsLastCheck', { when: formatTime(row.checkedAt ?? row.seenAt) })}
                  {row.expires === null ? '' : ` · ${t('settings.signinsExpires', { when: formatTime(row.expires) })}`}
                  {row.auth.length === 0 ? '' : ` · ${t('settings.signinsCookies', { names: row.auth.map((cookie) => cookie.name).join(', ') })}`}
                </div>
                <div className="skills-row">
                  <label className="hint">
                    <input
                      checked={row.keepAlive}
                      onChange={(event) =>
                        void window.aster.signins.keepAlive(row.site, event.target.checked).then(adopt).catch(() => undefined)
                      }
                      type="checkbox"
                    />{' '}
                    {t('settings.signinsKeepAlive')}
                  </label>
                  <button
                    className="skills-button"
                    onClick={() => void window.aster.signins.renew(row.site).then(adopt).catch(() => undefined)}
                    type="button"
                  >
                    {t('settings.signinsRenew')}
                  </button>
                  <button
                    className="skills-button"
                    onClick={() => void window.aster.signins.remove(row.site).then(adopt).catch(() => undefined)}
                    type="button"
                  >
                    {t('settings.signinsRemove')}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
