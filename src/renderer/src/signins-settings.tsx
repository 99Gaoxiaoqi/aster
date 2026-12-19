/**
 * The tracked sign-ins: one row per site, how it stands, when it was last checked, and when it ends.
 *
 * The list is the store's, read on mount and on every push from main. Nothing here decides a state:
 * the browser is the only thing that can see the cookies and the page, and a row that recomputed
 * "signed out" from whatever it had would eventually disagree with the notification that just fired.
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { LogIn } from 'lucide-react'

import type { SignInRow } from '../../shared/signins'
import { settingsB7Copy } from './copy/settings-b7'
import { describeAge } from './relative-time'
import { SettingsEmptyState } from './settings-empty-state'
import { useLanguage, useTranslate } from './use-i18n'

const STATE_KEY = {
  signedIn: 'signins.state.signedIn',
  expiring: 'signins.state.expiring',
  signedOut: 'signins.state.signedOut',
  unknown: 'signins.state.unknown'
} as const

export function SignInsSettings(): ReactElement {
  const t = useTranslate()
  const copy = settingsB7Copy(useLanguage())
  const [rows, setRows] = useState<SignInRow[]>([])
  const [read, setRead] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const now = Date.now()

  const load = (): void => {
    void window.aster.signins
      .list()
      .then((next) => {
        setRows(next)
        setRead(true)
      })
      .catch(() => {
        setRead(true)
        setNotice(t('signins.readFailed'))
      })
  }

  useEffect(() => {
    load()
    return window.aster.onEvent((event) => {
      if (event.type === 'signins') setRows(event.rows)
    })
  }, [])

  const act = (site: string, work: () => Promise<SignInRow[]>): void => {
    setBusy(site)
    setNotice('')
    void work()
      .then((next) => setRows(next))
      .catch(() => setNotice(t('signins.actionFailed')))
      .finally(() => setBusy(''))
  }

  return (
    <section aria-label={t('signins.section')} className="signins-view">
      <h3>{t('signins.section')}</h3>
      {read && rows.length === 0 ? null : (
        <button
          className="ghost"
          disabled={busy === '*'}
          onClick={() => act('*', () => window.aster.signins.check())}
          type="button"
        >
          {busy === '*' ? t('signins.checking') : t('signins.checkAll')}
        </button>
      )}

      {!read ? <p className="signins-status">{t('signins.reading')}</p> : null}
      {read && rows.length === 0 ? (
        <SettingsEmptyState
          icon={<LogIn size={24} strokeWidth={1.75} />}
          title={copy.signinsTitle}
          body={t('signins.empty')}
          action={{
            label: busy === '*' ? t('signins.checking') : t('signins.checkAll'),
            onClick: () => act('*', () => window.aster.signins.check()),
            disabled: busy === '*'
          }}
        />
      ) : null}

      <ul className="signins-list">
        {rows.map((row) => (
          <li className={`signins-item signins-${row.state}`} key={row.site}>
            <div className="signins-main">
              <div className="signins-site">
                <span className="signins-state">{t(STATE_KEY[row.state])}</span>
                <span>{row.site}</span>
                {row.who === null ? null : <span className="signins-who">{row.who}</span>}
              </div>
              <div className="signins-meta">
                <span>
                  {t('signins.lastChecked', {
                    age: row.lastCheckedAt === null ? t('signins.never') : describeAge(row.lastCheckedAt, now, t)
                  })}
                </span>
                <span>
                  {t('signins.expires', {
                    when:
                      row.expiresAt === null
                        ? t('signins.sessionOnly')
                        : new Date(row.expiresAt).toLocaleDateString()
                  })}
                </span>
              </div>
            </div>
            <div className="signins-actions">
              <button
                className="ghost"
                disabled={busy === row.site}
                onClick={() => act(row.site, () => window.aster.signins.renew(row.site))}
                type="button"
              >
                {busy === row.site ? t('signins.renewing') : t('signins.renew')}
              </button>
              <button className="ghost" onClick={() => void window.aster.signins.open(row.site)} type="button">
                {t('signins.open')}
              </button>
              <button
                className="ghost signins-remove"
                onClick={() => act(row.site, () => window.aster.signins.remove(row.site))}
                type="button"
              >
                {t('signins.remove')}
              </button>
            </div>
          </li>
        ))}
      </ul>

      {notice !== '' ? <p className="chat-error" role="alert">{notice}</p> : null}
    </section>
  )
}
