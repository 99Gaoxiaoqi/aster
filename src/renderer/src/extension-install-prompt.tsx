import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { PERMISSION_TEXT, summarizeSites, type ExtensionPrompt } from '../../shared/extensions'
import { extensionPermissionName, extensionPermissionPromptCopy } from './copy/extension-prompt'
import { useShell } from './store'
import { useLanguage, useTranslate } from './use-i18n'
import type { Language } from './i18n'

type Translate = (key: string, params?: Record<string, string | number>) => string

/** Chrome permission id → the sentence a person reads; an id with no row is shown as itself. */
const permissionLine = (permission: string, t: Translate, language: Language): string => {
  const named = extensionPermissionName(language, permission)
  if (named !== null) return named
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
  const language = useLanguage()
  const [prompt, setPrompt] = useState<ExtensionPrompt | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const setPromptOpen = useShell((state) => state.setExtensionPromptOpen)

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

  // The page is a native view above the DOM: without this the permission card would be painted
  // underneath the very page the extension is asking to read.
  useEffect(() => {
    setPromptOpen(prompt !== null)
  }, [prompt, setPromptOpen])

  const answer = (allowed: boolean): void => {
    if (prompt === null) return
    setBusy(true)
    setError('')
    void window.aster.extensions
      .answerPrompt(prompt.id, allowed)
      .then((state) => setPrompt(state.prompt))
      .catch(() => setError(t('extension.prompt.failed')))
      .finally(() => setBusy(false))
  }

  // Esc is the "no" the dialog would otherwise not offer from the keyboard. No answer is not a yes:
  // main treats an unanswered prompt as a refusal, so closing it is the same decision as Cancel.
  useEffect(() => {
    if (prompt === null) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (!busy) answer(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [prompt, busy])

  if (prompt === null) return null

  const permissionPrompt = prompt.kind === 'permission' ? extensionPermissionPromptCopy(language, prompt.name) : null
  const site = prompt.kind === 'permission' && prompt.sites.length === 0 ? null : siteLine(prompt.sites, t)
  const lines = prompt.permissions.map((permission) => permissionLine(permission, t, language))

  return (
    <div className="overlay">
      <section aria-labelledby="extension-prompt-title" aria-modal="true" className="dialog" role="dialog">
        <h2 id="extension-prompt-title">{permissionPrompt === null ? t('extension.prompt.title', { name: prompt.name }) : permissionPrompt.title}</h2>
        <p>
          {prompt.version === '' ? null : `${t('extension.prompt.version')} ${prompt.version}`}
          {prompt.description === '' ? null : ` · ${prompt.description}`}
          {permissionPrompt === null ? null : ` · ${permissionPrompt.description}`}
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
            {permissionPrompt === null ? t('extension.prompt.add') : permissionPrompt.allow}
          </button>
        </div>
      </section>
    </div>
  )
}
