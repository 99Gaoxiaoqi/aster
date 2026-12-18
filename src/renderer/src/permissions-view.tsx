import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { ShieldCheck } from 'lucide-react'

import type { ConfirmAction } from '../../shared/types'
import { settingsB7Copy } from './copy/settings-b7'
import { describeAge } from './relative-time'
import { SettingsEmptyState } from './settings-empty-state'
import { useLanguage, useTranslate } from './use-i18n'
import { ACTION_KEY } from './permission-actions'
import { groupByOrigin } from './permissions-list'
import type { PermissionRow } from './permissions-list'

/**
 * Remembered site permissions, and the way to take one back.
 *
 * The list comes from the same store the permission card writes to, so what is shown here is exactly
 * what would be honoured on the next request - a page that remembered its own copy would eventually
 * disagree with the thing enforcing it.
 */

/** Action id → catalog key. The words live in the catalogs, next to every other word a person reads. */
export function PermissionsView(): ReactElement {
  const t = useTranslate()
  const copy = settingsB7Copy(useLanguage())
  const [rows, setRows] = useState<PermissionRow[]>([])
  const [read, setRead] = useState(false)
  const [notice, setNotice] = useState('')

  const reload = useCallback((): void => {
    void window.aster.permission
      .list()
      .then((next) => {
        setRows(next)
        setRead(true)
      })
      .catch(() => {
        setNotice(t('permission.readFailed'))
        setRead(true)
      })
  }, [])

  useEffect(reload, [reload])

  const forget = (origin: string, action: ConfirmAction): void => {
    setNotice('')
    void window.aster.permission
      .forget(origin, action)
      .then(() => reload())
      .catch(() => setNotice(t('permission.revokeFailed')))
  }

  const groups = groupByOrigin(rows)
  const now = Date.now()

  return (
    <section className="permissions-view" aria-label={t('permission.section')}>
      <h3>{t('permission.section')}</h3>
      {!read ? <p className="permissions-status">{t('permission.reading')}</p> : null}

      {read && groups.length === 0 ? (
        <SettingsEmptyState
          icon={<ShieldCheck size={24} strokeWidth={1.75} />}
          title={copy.permissionsTitle}
          body={t('permission.empty')}
        />
      ) : null}

      {groups.map((group) => (
        <div key={group.origin} className="permissions-group">
          <div className="permissions-origin">{group.origin}</div>
          <ul className="permissions-list">
            {group.rows.map((row) => (
              <li key={row.action} className="permissions-item">
                <span>{t(ACTION_KEY[row.action])}</span>
                <span className="permissions-age">{describeAge(row.updatedAt, now, t)}</span>
                <button type="button" className="ghost" onClick={() => forget(row.origin, row.action)}>
                  {t('permission.revoke')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {notice !== '' ? <p className="chat-error" role="alert">{notice}</p> : null}
    </section>
  )
}
