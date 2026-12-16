/**
 * The one visible result of the one-time session migration.
 *
 * Main writes the notice into the migration marker; the behaviour read returns it with the settings
 * snapshot. A person who never opens Settings still sees the shell line, and a failure count is not
 * left only in a log.
 */
import { useEffect, useState, type ReactElement } from 'react'

export const SessionMigrationBanner = (): ReactElement | null => {
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let cancelled = false
    void window.aster.behaviour
      .read()
      .then((raw) => {
        if (cancelled || raw === null || typeof raw !== 'object') return
        const value = (raw as { sessionMigrationNotice?: unknown }).sessionMigrationNotice
        if (typeof value === 'string') setNotice(value)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  if (notice === '') return null

  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px',
        fontSize: 'calc(12px * var(--font-scale))',
        color: 'var(--ink)',
        background: 'var(--surface)',
        borderBottom: '1px solid var(--separator)'
      }}
    >
      <span>{notice}</span>
    </div>
  )
}
