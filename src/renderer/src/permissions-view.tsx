import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import type { ConfirmAction } from '../../shared/types'
import { describeAge } from './relative-time'
import { groupByOrigin } from './permissions-list'
import type { PermissionRow } from './permissions-list'

/**
 * Remembered site permissions, and the way to take one back.
 *
 * The list comes from the same store the permission card writes to, so what is shown here is exactly
 * what would be honoured on the next request - a page that remembered its own copy would eventually
 * disagree with the thing enforcing it.
 */

const ACTION_LABEL: Record<ConfirmAction, string> = {
  send: '发送',
  post: '发布',
  submit: '提交表单',
  pay: '支付',
  delete: '删除',
  upload: '上传'
}


export function PermissionsView(): ReactElement {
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
        setNotice('读取失败：后台没有响应')
        setRead(true)
      })
  }, [])

  useEffect(reload, [reload])

  const forget = (origin: string, action: ConfirmAction): void => {
    setNotice('')
    void window.aster.permission
      .forget(origin, action)
      .then(() => reload())
      .catch(() => setNotice('撤销失败，列表未改变'))
  }

  const groups = groupByOrigin(rows)
  const now = Date.now()

  return (
    <section className="permissions-view" aria-label="站点权限">
      {!read ? <p className="permissions-status">正在读取…</p> : null}

      {read && groups.length === 0 ? (
        <p className="permissions-empty">还没有记住任何站点权限。勾选「记住这个选择」后，授权才会出现在这里。</p>
      ) : null}

      {groups.map((group) => (
        <div key={group.origin} className="permissions-group">
          <div className="permissions-origin">{group.origin}</div>
          <ul className="permissions-list">
            {group.rows.map((row) => (
              <li key={row.action} className="permissions-item">
                <span>{ACTION_LABEL[row.action]}</span>
                <span className="permissions-age">{describeAge(row.updatedAt, now)}</span>
                <button type="button" className="permissions-revoke" onClick={() => forget(row.origin, row.action)}>
                  撤销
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
