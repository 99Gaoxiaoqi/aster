/**
 * Proxy and website sign-in prompt. Main owns the pending request and the timeout; this only collects
 * the answer for the one event it was sent. Passwords never enter the store, a toast or the console.
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { AuthPrompt } from '../../shared/auth'
import { useTranslate } from './use-i18n'
import { useCoversPage } from './covering-page'

export function AuthPromptDialog({ onOpenChange }: { onOpenChange?: (open: boolean) => void } = {}): ReactElement | null {
  const t = useTranslate()
  const [prompt, setPrompt] = useState<AuthPrompt | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const userRef = useRef<HTMLInputElement>(null)

  useEffect(
    () =>
      window.aster.onEvent((event) => {
        if (event.type !== 'authPrompt') return
        setPrompt(event.prompt)
        setUsername('')
        setPassword('')
        setBusy(false)
        if (event.prompt !== null) window.setTimeout(() => userRef.current?.focus(), 0)
      }),
    []
  )

  useEffect(() => {
    onOpenChange?.(prompt !== null)
  }, [onOpenChange, prompt])
  useCoversPage(prompt !== null)

  if (prompt === null) return null
  const submit = async (): Promise<void> => {
    setBusy(true)
    const accepted = await window.aster.auth.answer(prompt.id, username, password).catch(() => false)
    if (!accepted) setBusy(false)
  }
  const cancel = async (): Promise<void> => {
    setBusy(true)
    await window.aster.auth.answer(prompt.id).catch(() => false)
    setBusy(false)
  }
  const host =
    prompt.port > 0 && !prompt.host.endsWith(`:${prompt.port}`) ? `${prompt.host}:${prompt.port}` : prompt.host
  return (
    <div className="auth-backdrop" role="presentation">
      <form
        className="auth-prompt"
        role="dialog"
        aria-modal="true"
        aria-label={t(prompt.kind === 'proxy' ? 'auth.proxyTitle' : 'auth.siteTitle')}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <h2>{t(prompt.kind === 'proxy' ? 'auth.proxyTitle' : 'auth.siteTitle')}</h2>
        <p>{t(prompt.kind === 'proxy' ? 'auth.proxyBody' : 'auth.siteBody', { host })}</p>
        {prompt.retry ? <p className="auth-retry">{t('auth.retry')}</p> : null}
        <label>
          <span>{t('auth.username')}</span>
          <input
            ref={userRef}
            type="text"
            autoComplete="username"
            value={username}
            disabled={busy}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        <label>
          <span>{t('auth.password')}</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <div className="auth-actions">
          <button type="button" disabled={busy} onClick={() => void cancel()}>
            {t('auth.cancel')}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {t('auth.submit')}
          </button>
        </div>
      </form>
    </div>
  )
}
