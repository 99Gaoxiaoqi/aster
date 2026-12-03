import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import {
  NEW_REMOTE_PROFILE,
  REMOTE_AUTO_OFF,
  needsSignInWarning,
  remoteSnippets,
  type RemoteState,
  type RemoteTunnel
} from '../../shared/remote'
import { useTranslate } from './use-i18n'
import { readableError } from './surface-error'

interface ProfileRow {
  id: string
  name: string
}

/**
 * Settings › Remote access.
 *
 * Off until the switch is on, and then only in the Profile chosen here. The two decisions this
 * surface must not hide:
 *
 *   Choosing an existing Profile exposes every account signed in to it, so picking one shows the
 *   warning and the switch stays disabled until it is acknowledged. The Profile this app made for
 *   remote use (empty, signed in nowhere) needs no acknowledgement.
 *
 *   The key is never rendered from the state. Show and Copy each ask main for it; the state only
 *   says whether it exists, so a renderer that reads state by accident cannot put the key on screen.
 */
export function RemoteSettings(): ReactElement {
  const t = useTranslate()
  const [state, setState] = useState<RemoteState | null>(null)
  const [profiles, setProfiles] = useState<ProfileRow[]>([])
  const [read, setRead] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [choice, setChoice] = useState<string>(NEW_REMOTE_PROFILE)
  const [confirmed, setConfirmed] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [keyValue, setKeyValue] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tunnel, setTunnel] = useState<RemoteTunnel>('quick')
  const [hostname, setHostname] = useState('')
  const [tunnelToken, setTunnelToken] = useState('')
  const initialized = useRef(false)

  const refresh = useCallback(async () => {
    try {
      const [next, list] = await Promise.all([window.aster.remote.state(), window.aster.profiles.state()])
      setState(next)
      const rows: unknown = (list as { profiles?: unknown } | null)?.profiles
      setProfiles(Array.isArray(rows) ? (rows as ProfileRow[]) : [])
      if (next !== null && !initialized.current) {
        initialized.current = true
        setTunnel(next.tunnel)
        setHostname(next.hostname)
        if (next.profileId !== null) setChoice(next.profileId)
      }
      setRead(true)
    } catch (failure) {
      setError(t('remote.readFailed', { detail: readableError(failure) }))
      setRead(true)
    }
  }, [t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  /** Run one main-process action, then show the state it answered with. */
  const run = async (action: () => Promise<RemoteState | null>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await action()
      if (next === null) setError(t('remote.notReady'))
      else {
        setState(next)
        // Turning it on for a new Profile adds a row to the picker; read the list again so the
        // chosen Profile can be named instead of leaving the select blank.
        await refresh()
      }
    } catch (failure) {
      setError(t('remote.actionFailed', { detail: readableError(failure) }))
    } finally {
      setBusy(false)
    }
  }

  const copy = async (text: string, which: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(which)
      setTimeout(() => setCopied(null), 1_500)
    } catch {
      setError(t('remote.copyFailed'))
    }
  }

  const secret = async (): Promise<string | null> => {
    try {
      return await window.aster.remote.token()
    } catch (failure) {
      setError(t('remote.actionFailed', { detail: readableError(failure) }))
      return null
    }
  }

  const reveal = async (): Promise<void> => {
    if (showKey) {
      setShowKey(false)
      return
    }
    const token = await secret()
    setKeyValue(token)
    setShowKey(token !== null)
  }

  const copyKey = async (): Promise<void> => {
    const token = await secret()
    if (token !== null) await copy(token, 'key')
  }

  const snippetBase = state === null ? '' : state.publicUrl ?? state.localUrl ?? ''
  const snippetToken = showKey && keyValue !== null ? keyValue : '•••••••••••••••••••••••••••••••••••••••••••'
  const snippets = snippetBase === '' ? null : remoteSnippets(snippetBase, snippetToken)
  const warning = state !== null && !state.enabled && needsSignInWarning(choice, state.ownProfileId)
  const canEnable = state !== null && state.canEncrypt && !busy && (!warning || confirmed)
  const currentProfile = state?.profileId === null || state?.profileId === undefined
    ? null
    : profiles.find((profile) => profile.id === state.profileId) ?? null

  const statusText = (value: RemoteState): string => {
    if (value.status === 'starting') {
      if (value.step === 'download') {
        return t('remote.startingDownload', { percent: Math.round((value.progress ?? 0) * 100) })
      }
      return t('remote.startingConnect')
    }
    if (value.status === 'on') return t('remote.on')
    if (value.status === 'error') return t('remote.error', { detail: value.error ?? '' })
    return t('remote.off')
  }

  const copySnippet = async (kind: 'claude' | 'json'): Promise<void> => {
    if (snippetBase === '') return
    const token = await secret()
    if (token === null) return
    const built = remoteSnippets(snippetBase, token)
    await copy(kind === 'claude' ? built.claudeCode : built.json, kind)
  }

  return (
    <section className="profiles-settings" aria-label={t('remote.section')}>
      <div className="profiles-title">{t('remote.section')}</div>
      <p className="profiles-hint">{t('remote.hint')}</p>

      {!read ? <p className="profiles-status">{t('remote.reading')}</p> : null}
      {read && state === null ? <p className="profiles-status">{t('remote.notReady')}</p> : null}

      {state !== null ? (
        <>
          <label className="profiles-row">
            <input
              checked={state.enabled}
              disabled={busy || (!state.enabled && !canEnable)}
              onChange={() => void run(() => (state.enabled ? window.aster.remote.turnOff() : window.aster.remote.turnOn(choice)))}
              type="checkbox"
            />
            <span className="profiles-name">{t('remote.enable')}</span>
            <span className="profiles-count">{statusText(state)}</span>
          </label>

          {!state.canEncrypt ? <p className="profiles-status">{t('remote.encryptionUnavailable')}</p> : null}

          <label className="field">
            <span>{t('remote.profile')}</span>
            <select
              disabled={state.enabled || busy}
              onChange={(event) => {
                setChoice(event.target.value)
                setConfirmed(false)
              }}
              value={state.enabled && state.profileId !== null ? state.profileId : choice}
            >
              <option value={NEW_REMOTE_PROFILE}>{t('remote.newProfile')}</option>
              {profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
            <small>{t('remote.profileHint')}</small>
          </label>

          {warning ? (
            <div className="profiles-row">
              <span className="profiles-danger">{t('remote.warning')}</span>
              <label>
                <input checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} type="checkbox" />
                {t('remote.warningConfirm')}
              </label>
            </div>
          ) : null}

          {state.enabled ? (
            <>
              <label className="field">
                <span>{t('remote.publicUrl')}</span>
                <input readOnly value={state.publicUrl ?? t('remote.publicUrlWaiting')} />
              </label>
              <label className="field">
                <span>{t('remote.localUrl')}</span>
                <input readOnly value={state.localUrl ?? t('remote.notRunning')} />
              </label>

              <div className="field">
                <span>{t('remote.key')}</span>
                <div className="remote-actions">
                  <input
                    aria-label={t('remote.key')}
                    className="remote-key"
                    readOnly
                    type={showKey ? 'text' : 'password'}
                    value={showKey ? keyValue ?? '' : '••••••••••••••••••••••••••••'}
                  />
                  <button className="profiles-button" disabled={busy} onClick={() => void reveal()} type="button">
                    {showKey ? t('remote.hide') : t('remote.show')}
                  </button>
                  <button className="profiles-button" disabled={busy} onClick={() => void copyKey()} type="button">
                    {copied === 'key' ? t('remote.copied') : t('remote.copy')}
                  </button>
                  <button
                    className="profiles-danger"
                    disabled={busy}
                    onClick={() => void run(async () => {
                      const next = await window.aster.remote.rotateKey()
                      setKeyValue(null)
                      setShowKey(false)
                      return next
                    })}
                    type="button"
                  >
                    {t('remote.newKey')}
                  </button>
                </div>
                <small>{t('remote.keyHint')}</small>
              </div>

              {snippets !== null ? (
                <div className="field">
                  <span>{t('remote.snippet')}</span>
                  <small>{t('remote.snippetHint', { url: snippetBase })}</small>
                  <div className="remote-actions">
                    <button className="profiles-button" onClick={() => void copySnippet('claude')} type="button">
                      {copied === 'claude' ? t('remote.copied') : t('remote.snippetClaude')}
                    </button>
                    <button className="profiles-button" onClick={() => void copySnippet('json')} type="button">
                      {copied === 'json' ? t('remote.copied') : t('remote.snippetJson')}
                    </button>
                  </div>
                  <pre className="remote-code">{snippets.claudeCode}</pre>
                </div>
              ) : null}

              <div className="profiles-row">
                <span className="profiles-count">{t('remote.sessions', { count: state.sessions })}</span>
                <button className="profiles-button" disabled={busy || state.sessions === 0} onClick={() => void run(() => window.aster.remote.disconnectAll())} type="button">
                  {t('remote.disconnectAll')}
                </button>
                <button className="profiles-danger" disabled={busy} onClick={() => void run(() => window.aster.remote.turnOff())} type="button">
                  {t('remote.stop')}
                </button>
              </div>

              {currentProfile !== null ? <p className="profiles-status">{currentProfile.name}</p> : null}
            </>
          ) : null}

          <label className="field">
            <span>{t('remote.tunnel')}</span>
            <select
              disabled={state.enabled || busy}
              onChange={(event) => setTunnel(event.target.value === 'named' ? 'named' : 'quick')}
              value={tunnel}
            >
              <option value="quick">{t('remote.tunnelQuick')}</option>
              <option value="named">{t('remote.tunnelNamed')}</option>
            </select>
          </label>

          {tunnel === 'named' ? (
            <>
              <label className="field">
                <span>{t('remote.hostname')}</span>
                <input
                  disabled={state.enabled || busy}
                  onChange={(event) => setHostname(event.target.value)}
                  placeholder="aster.example.com"
                  value={hostname}
                />
              </label>
              <label className="field">
                <span>{t('remote.token')}</span>
                <input
                  disabled={state.enabled || busy}
                  onChange={(event) => setTunnelToken(event.target.value)}
                  placeholder={state.hasTunnelToken ? t('remote.tokenSaved') : ''}
                  type="password"
                  value={tunnelToken}
                />
              </label>
            </>
          ) : null}

          {!state.enabled ? (
            <button
              className="profiles-button"
              disabled={busy}
              onClick={() => void run(async () => {
                const next = await window.aster.remote.setTunnel({
                  tunnel,
                  hostname,
                  ...(tunnelToken === '' ? {} : { token: tunnelToken })
                })
                setTunnelToken('')
                return next
              })}
              type="button"
            >
              {t('remote.save')}
            </button>
          ) : null}

          <label className="field">
            <span>{t('remote.autoOffLabel')}</span>
            <select
              disabled={busy}
              onChange={(event) => void run(() => window.aster.remote.setAutoOff(Number(event.target.value)))}
              value={state.autoOffHours}
            >
              {REMOTE_AUTO_OFF.map((hours) => (
                <option key={hours} value={hours}>
                  {hours === 0 ? t('remote.autoOffNever') : t('remote.autoOff', { hours })}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}

      {error !== null ? <p className="chat-error" role="alert">{error}</p> : null}
    </section>
  )
}
