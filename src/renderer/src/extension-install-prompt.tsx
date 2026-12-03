import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { PERMISSION_TEXT, summarizeSites, type ExtensionPrompt } from '../../shared/extensions'
import { useTranslate } from './use-i18n'

type Translate = (key: string, params?: Record<string, string | number>) => string

/** Chrome permission id → the sentence a person reads; an id with no row is shown as itself. */
const permissionLine = (permission: string, t: Translate): string => {
  const key = PERMISSION_TEXT[permission]
  return key === undefined ? permission : t(key)
}

/** What site access amounts to, in one sentence. */
const siteLine = (sites: readonly string[], t: Translate): string | null => {
  const summary = summarizeSites(sites)
  if (summary.all) return t('extension.prompt.allSites')
  if (summary.hosts.length === 1) return t('extension.prompt.oneSite', { site: summary.hosts[0] ?? '' })
  if (summary.hosts.length === 0) return null
  return t('extension.prompt.manySites', { sites: summary.hosts.join(', ') })
}

/**
 * "Add this extension?" - the last chance to refuse, with what it may do in view.
 *
 * The same prompt serves a store install and a local one, because the decision is the same one; what
 * differs is only where the package came from, and that is a line of text. No answer is not a yes:
 * main treats a prompt that goes unanswered as a refusal, and Cancel here is the explicit no.
 */
export function ExtensionInstallPrompt(): ReactElement | null {
  const t = useTranslate()
  const [prompt, setPrompt] = useState<ExtensionPrompt | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    void window.aster.extensions
      ?.state?.()
      .then((state) => {
        if (live) setPrompt(state.prompt)
      })
      .catch(() => undefined)
    const off = window.aster.onEvent((event) => {
      if (event.type === 'extensions') setPrompt(event.state.prompt)
    })
    return () => {
      live = false
      off()
    }
  }, [])

  if (prompt === null) return null

  const answer = (allowed: boolean): void => {
    setBusy(true)
    setError('')
    void window.aster.extensions
      .answerPrompt(prompt.id, allowed)
      .then((state) => setPrompt(state.prompt))
      .catch(() => setError(t('extension.prompt.failed')))
      .finally(() => setBusy(false))
  }

  const site = siteLine(prompt.sites, t)
  const lines = prompt.permissions.map((permission) => permissionLine(permission, t))

  return (
    <div className="overlay">
      <section aria-labelledby="extension-prompt-title" aria-modal="true" className="dialog" role="dialog">
        <h2 id="extension-prompt-title">{t('extension.prompt.title', { name: prompt.name })}</h2>
        <p>
          {prompt.version === '' ? null : `${t('extension.prompt.version')} ${prompt.version}`}
          {prompt.description === '' ? null : ` · ${prompt.description}`}
        </p>
        {prompt.replaces === undefined ? null : (
          <p>{t('extension.prompt.replaces', { version: prompt.replaces })}</p>
        )}
        {lines.length === 0 && site === null ? <p>{t('extension.prompt.nothing')}</p> : null}
        {site === null ? null : (
          <p>
            <strong>{t('extension.prompt.sites')}</strong> {site}
          </p>
        )}
        {lines.length === 0 ? null : (
          <>
            <p>{t('extension.prompt.can')}</p>
            <ul className="extension-permission-list">
              {lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </>
        )}
        {error === '' ? null : <p className="chat-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button className="ghost" disabled={busy} onClick={() => answer(false)} type="button">
            {t('extension.prompt.cancel')}
          </button>
          <button className="primary" disabled={busy} onClick={() => answer(true)} type="button">
            {t('extension.prompt.add')}
          </button>
        </div>
      </section>
    </div>
  )
}
