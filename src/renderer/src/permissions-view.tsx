import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import type { ConfirmAction } from '../../shared/types'
import { describeAge } from './relative-time'
import { useTranslate } from './use-i18n'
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
const ACTION_KEY: Record<ConfirmAction, string> = {
  send: 'permission.action.send',
  post: 'permission.action.post',
  submit: 'permission.action.submit',
  pay: 'permission.action.pay',
  delete: 'permission.action.delete',
  upload: 'permission.action.upload'
}


export function PermissionsView(): ReactElement {
  const t = useTranslate()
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
      {!read ? <p className="permissions-status">{t('permission.reading')}</p> : null}

      {read && groups.length === 0 ? (
        <p className="permissions-empty">{t('permission.empty')}</p>
      ) : null}

      {groups.map((group) => (
        <div key={group.origin} className="permissions-group">
          <div className="permissions-origin">{group.origin}</div>
          <ul className="permissions-list">
            {group.rows.map((row) => (
              <li key={row.action} className="permissions-item">
                <span>{t(ACTION_KEY[row.action])}</span>
                <span className="permissions-age">{describeAge(row.updatedAt, now, t)}</span>
                <button type="button" className="permissions-revoke" onClick={() => forget(row.origin, row.action)}>
                  {t('permission.revoke')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {notice !== '' ? <p className="permissions-status">{notice}</p> : null}
    </section>
  )
}
