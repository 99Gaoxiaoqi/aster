import { useState } from 'react'
import { useShell } from './store'
import { readableError } from './surface-error'
import type { ConfirmAction, PermissionCard } from '../../shared/types'

const ACTION_LABEL: Record<ConfirmAction, string> = {
  send: 'Send',
  post: 'Post',
  submit: 'Submit',
  pay: 'Pay',
  delete: 'Delete',
  upload: 'Upload'
}

function permissionRows(card: PermissionCard): Array<{ label?: string; value: string }> {
  const rows: Array<{ label?: string; value: string }> = []
  if (card.site) rows.push({ label: 'Site', value: card.site })
  if (card.recipient) rows.push({ label: 'To', value: card.recipient })
  if (card.amount) rows.push({ label: 'Amount', value: card.amount })
  if (card.merchant) rows.push({ label: 'Merchant', value: card.merchant })
  if (card.item) rows.push({ label: card.action === 'delete' ? 'Deletes' : card.action === 'upload' ? 'Uploads' : 'Form', value: card.item })
  for (const detail of card.details ?? []) rows.push({ value: detail })
  return rows.map(({ label, value }) => ({ ...(label ? { label } : {}), value }))
}

export function PermissionCardView() {
  const card = useShell((state) => state.permission)
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!card) return null

  const respond = (allowed: boolean) => {
    setBusy(true)
    setError(null)
    void window.aster.permission.respond(card.id, allowed, allowed && remember)
      .catch((caught: unknown) => setError(readableError(caught)))
      .finally(() => setBusy(false))
  }

  return (
    <section aria-label="Agent permission request" className={`permission-card${card.destructive ? ' dangerous' : ''}`}>
      <div className="permission-head">
        <span className="permission-kind">{ACTION_LABEL[card.action]}</span>
        {card.site ? <span className="permission-site">{card.site}</span> : null}
      </div>
      <h3>{card.summary}</h3>
      {card.detail ? <p className="permission-detail">{card.detail}</p> : null}
      {card.message ? <blockquote>{card.message}</blockquote> : null}

      {permissionRows(card).length > 0 ? (
        <dl className="permission-rows">
          {permissionRows(card).map((row, index) => (
            <div key={`${row.label ?? 'detail'}-${index}`}>
              {row.label ? <dt>{row.label}</dt> : null}
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {card.rememberable ? (
        <label className="remember-row">
          <input
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
            type="checkbox"
          />
          <span>Always {ACTION_LABEL[card.action].toLowerCase()} on {card.site}</span>
        </label>
      ) : card.destructive ? (
        <p className="risk-note">This action is high risk, so Aster will ask every time.</p>
      ) : null}

      {error ? <p className="permission-error">{error}</p> : null}
      <div className="permission-actions">
        <button className="ghost" disabled={busy} onClick={() => respond(false)} type="button">Not now</button>
        <button className={`${card.destructive ? 'danger-solid' : 'primary'}`} disabled={busy} onClick={() => respond(true)} type="button">
          {ACTION_LABEL[card.action]}
        </button>
      </div>
    </section>
  )
}
