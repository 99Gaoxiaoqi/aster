import { useEffect, useState } from 'react'
import { useShell } from './store'
import { useTranslate } from './use-i18n'
import { ACTION_KEY } from './permission-actions'
import { readableError } from './surface-error'
import type { PermissionCard } from '../../shared/types'

type Translate = (key: string, params?: Record<string, string | number>) => string

function permissionRows(card: PermissionCard, t: Translate): Array<{ label?: string; value: string }> {
  const rows: Array<{ label?: string; value: string }> = []
  if (card.site) rows.push({ label: t('permission.site'), value: card.site })
  if (card.recipient) rows.push({ label: t('permission.to'), value: card.recipient })
  if (card.amount) rows.push({ label: t('permission.amount'), value: card.amount })
  if (card.merchant) rows.push({ label: t('permission.merchant'), value: card.merchant })
  const itemLabel =
    card.action === 'delete'
      ? t('permission.deletes')
      : card.action === 'upload'
        ? t('permission.uploads')
        : t('permission.form')
  if (card.item) rows.push({ label: itemLabel, value: card.item })
  for (const detail of card.details ?? []) rows.push({ value: detail })
  return rows.map(({ label, value }) => ({ ...(label ? { label } : {}), value }))
}

export function PermissionCardView() {
  const t = useTranslate()
  const card = useShell((state) => state.permission)
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // A remembered checkbox belongs to the card it was ticked on: the next question starts unchecked.
  useEffect(() => {
    setRemember(false)
    setError(null)
  }, [card?.id])

  if (!card) return null
  const actionLabel = t(ACTION_KEY[card.action])
  const rows = permissionRows(card, t)

  const respond = (allowed: boolean) => {
    setBusy(true)
    setError(null)
    void window.aster.permission.respond(card.id, allowed, allowed && remember)
      .catch((caught: unknown) => setError(readableError(caught)))
      .finally(() => setBusy(false))
  }

  return (
    <section aria-label={t('permission.label')} className={`permission-card${card.destructive ? ' dangerous' : ''}`}>
      <div className="permission-head">
        <span className="permission-kind">{actionLabel}</span>
        {card.site ? <span className="permission-site">{card.site}</span> : null}
      </div>
      <h3>{card.summary}</h3>
      {card.detail ? <p className="permission-detail">{card.detail}</p> : null}
      {card.command ? <pre className="permission-command">{card.command}</pre> : null}
      {card.message ? <blockquote>{card.message}</blockquote> : null}

      {rows.length > 0 ? (
        <dl className="permission-rows">
          {rows.map((row, index) => (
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
          <span>
            {card.action === 'run'
              ? t('permission.rememberRun')
              : t('permission.remember', { site: card.site ?? '', action: actionLabel })}
          </span>
        </label>
      ) : card.destructive ? (
        <p className="risk-note">{t('permission.riskNote')}</p>
      ) : null}

      {error ? <p className="permission-error">{error}</p> : null}
      <div className="permission-actions">
        <button className="ghost" disabled={busy} onClick={() => respond(false)} type="button">{t('permission.notNow')}</button>
        <button className={`${card.destructive ? 'danger-solid' : 'primary'}`} disabled={busy} onClick={() => respond(true)} type="button">
          {actionLabel}
        </button>
      </div>
    </section>
  )
}
