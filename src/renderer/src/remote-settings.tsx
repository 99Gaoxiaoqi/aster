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
import { useLanguage, useTranslate } from './use-i18n'
import { fillRemoteCopy, remoteKeysCopy, type RemoteKeysCopy } from './copy/remote-keys'
import { readableError } from './surface-error'

interface ProfileRow {
  id: string
  name: string
}

type Translate = (key: string, params?: Record<string, string | number>) => string

export interface RemoteTunnelGroupProps {
  enabled: boolean
  busy: boolean
  tunnel: RemoteTunnel
  hostname: string
  tunnelToken: string
  hasTunnelToken: boolean
  copy: RemoteKeysCopy
  t: Translate
  onTunnel: (value: RemoteTunnel) => void
  onHostname: (value: string) => void
  onToken: (value: string) => void
  onSave: () => void
}

/**
 * The tunnel settings under the remote-access switch. They are configured before the switch is
 * turned on and locked while it runs, so the hint above them says which state the group is in and
 * is wired to the whole group with aria-describedby.
 */
export function RemoteTunnelGroup({
  enabled,
  busy,
  tunnel,
  hostname,
  tunnelToken,
  hasTunnelToken,
  copy,
  t,
  onTunnel,
  onHostname,
  onToken,
  onSave
}: RemoteTunnelGroupProps): ReactElement {
  return (
    <div className="remote-tunnel-group" role="group" aria-describedby="remote-tunnel-hint">
      <p id="remote-tunnel-hint" className="profiles-status remote-tunnel-hint">
        {enabled ? copy.tunnelHintOn : copy.tunnelHintOff}
      </p>
      <label className="field">
        <span>{t('remote.tunnel')}</span>
        <select disabled={enabled || busy} onChange={(event) => onTunnel(event.target.value === 'named' ? 'named' : 'quick')} value={tunnel}>
          <option value="quick">{t('remote.tunnelQuick')}</option>
          <option value="named">{t('remote.tunnelNamed')}</option>
        </select>
      </label>

      {tunnel === 'named' ? (
        <>
          <label className="field field-wide">
            <span>{t('remote.hostname')}</span>
            <input
              disabled={enabled || busy}
              onChange={(event) => onHostname(event.target.value)}
              placeholder="aster.example.com"
              value={hostname}
            />
          </label>
          <label className="field">
            <span>{t('remote.token')}</span>
            <input
              disabled={enabled || busy}
              onChange={(event) => onToken(event.target.value)}
              placeholder={hasTunnelToken ? t('remote.tokenSaved') : ''}
              type="password"
              value={tunnelToken}
            />
          </label>
        </>
      ) : null}

      {!enabled ? (
        <button className="primary" disabled={busy} onClick={onSave} type="button">
          {t('remote.save')}
        </button>
      ) : null}
    </div>
  )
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
  const language = useLanguage()
  const k = remoteKeysCopy(language)
  const [state, setState] = useState<RemoteState | null>(null)
  const [profiles, setProfiles] = useState<ProfileRow[]>([])
  const [read, setRead] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [choice, setChoice] = useState<string>(NEW_REMOTE_PROFILE)
  const [confirmed, setConfirmed] = useState(false)
  const [keySecrets, setKeySecrets] = useState<Record<string, string>>({})
  const [newKey, setNewKey] = useState<{ id: string; token: string } | null>(null)
  const [keyName, setKeyName] = useState('')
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

  const revealKey = async (id: string): Promise<void> => {
    if (keySecrets[id] !== undefined) {
      setKeySecrets((current) => {
        const next = { ...current }
        delete next[id]
        return next
      })
      return
    }
    try {
      const token = await window.aster.remote.keyToken(id)
      if (token !== null) setKeySecrets((current) => ({ ...current, [id]: token }))
    } catch (failure) {
      setError(t('remote.actionFailed', { detail: readableError(failure) }))
    }
  }

  const copyKey = async (id: string): Promise<void> => {
    try {
      const token = keySecrets[id] ?? (await window.aster.remote.keyToken(id))
      if (token === null) return
      await navigator.clipboard.writeText(token)
      setCopied(id)
      setTimeout(() => setCopied(null), 1_500)
    } catch {
      setError(k.copyFailed)
    }
  }

  const addKey = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const created = await window.aster.remote.addKey(keyName)
      if (created === null) setError(t('remote.notReady'))
      else {
        setState(created.state)
        setNewKey({ id: created.id, token: created.token })
        setKeyName('')
      }
    } catch (failure) {
      setError(fillRemoteCopy(k.addFailed, { detail: readableError(failure) }))
    } finally {
      setBusy(false)
    }
  }

  const revokeKey = async (id: string, name: string): Promise<void> => {
    if (!window.confirm(fillRemoteCopy(k.revokeConfirm, { name }))) return
    setKeySecrets((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    if (newKey?.id === id) setNewKey(null)
    await run(() => window.aster.remote.revokeKey(id))
  }

  const snippetBase = state === null ? '' : state.publicUrl ?? state.localUrl ?? ''
  const snippetToken = '•••••••••••••••••••••••••••••••••••••••••••'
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
      <h3 title={t('remote.hint')}>{t('remote.section')}</h3>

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
            <span title={t('remote.profileHint')}>{t('remote.profile')}</span>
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
          </label>

          {warning ? (
            <div className="profiles-row">
              <span className="profiles-warning">{t('remote.warning')}</span>
              <label>
                <input checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} type="checkbox" />
                {t('remote.warningConfirm')}
              </label>
            </div>
          ) : null}

          {state.enabled ? (
            <>
              <label className="field field-wide">
                <span>{t('remote.publicUrl')}</span>
                <input readOnly value={state.publicUrl ?? t('remote.publicUrlWaiting')} />
              </label>
              <label className="field field-wide">
                <span>{t('remote.localUrl')}</span>
                <input readOnly value={state.localUrl ?? t('remote.notRunning')} />
              </label>

              <div className="field">
                <span title={k.hint}>{k.title}</span>
                <p className="profiles-status">{k.hint}</p>
                {state.keys.length === 0 ? <p className="profiles-status">{k.empty}</p> : null}
                <ul className="remote-keys">
                  {state.keys.map((key) => (
                    <li className="remote-key-row" key={key.id}>
                      <div className="remote-key-head">
                        <span className="profiles-name">{key.name}</span>
                        <span className="profiles-count">
                          {key.lastUsedAt === null
                            ? k.neverUsed
                            : fillRemoteCopy(k.lastUsed, { time: new Date(key.lastUsedAt).toLocaleString() })}
                          {key.lastIp === null ? '' : ` · ${fillRemoteCopy(k.from, { ip: key.lastIp })}`}
                        </span>
                      </div>
                      {key.newIp !== null ? (
                        <div className="profiles-row">
                          <span className="profiles-warning">{fillRemoteCopy(k.newIp, { ip: key.newIp })}</span>
                          <button
                            className="ghost"
                            disabled={busy}
                            onClick={() => void run(() => window.aster.remote.dismissNewIp(key.id))}
                            type="button"
                          >
                            {k.newIpConfirm}
                          </button>
                        </div>
                      ) : null}
                      <div className="remote-actions">
                        <input
                          aria-label={key.name}
                          className="field-control remote-key"
                          readOnly
                          type={keySecrets[key.id] !== undefined ? 'text' : 'password'}
                          value={keySecrets[key.id] ?? '••••••••••••••••••••••••••••'}
                        />
                        <button className="ghost" disabled={busy} onClick={() => void revealKey(key.id)} type="button">
                          {keySecrets[key.id] !== undefined ? k.hide : k.show}
                        </button>
                        <button className="ghost" disabled={busy} onClick={() => void copyKey(key.id)} type="button">
                          {copied === key.id ? k.copied : k.copy}
                        </button>
                        <button className="ghost profiles-danger" disabled={busy} onClick={() => void revokeKey(key.id, key.name)} type="button">
                          {k.revoke}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                {newKey !== null ? (
                  <div className="profiles-row">
                    <span>{k.keyNew}</span>
                    <input aria-label={k.keyNew} className="field-control remote-key" readOnly type="text" value={newKey.token} />
                    <button className="ghost" onClick={() => void copy(newKey.token, 'new-key')} type="button">
                      {copied === 'new-key' ? k.copied : k.copy}
                    </button>
                  </div>
                ) : null}
                <div className="remote-actions">
                  <input
                    aria-label={k.nameLabel}
                    className="field-control"
                    onChange={(event) => setKeyName(event.target.value)}
                    placeholder={k.namePlaceholder}
                    value={keyName}
                  />
                  <button className="ghost" disabled={busy} onClick={() => void addKey()} type="button">
                    {k.add}
                  </button>
                </div>
                <div className="profiles-row">
                  <span className="profiles-count">{k.rotateHint}</span>
                  <button
                    className="ghost profiles-danger"
                    disabled={busy}
                    onClick={() => void run(async () => {
                      setNewKey(null)
                      setKeySecrets({})
                      return window.aster.remote.rotateKey()
                    })}
                    type="button"
                  >
                    {k.rotateAll}
                  </button>
                </div>
              </div>

              {snippets !== null ? (
                <div className="field">
                  <span title={t('remote.snippetHint', { url: snippetBase })}>{t('remote.snippet')}</span>
                  <div className="remote-actions">
                    <button className="ghost" onClick={() => void copySnippet('claude')} type="button">
                      {copied === 'claude' ? t('remote.copied') : t('remote.snippetClaude')}
                    </button>
                    <button className="ghost" onClick={() => void copySnippet('json')} type="button">
                      {copied === 'json' ? t('remote.copied') : t('remote.snippetJson')}
                    </button>
                  </div>
                  <pre className="remote-code">{snippets.claudeCode}</pre>
                </div>
              ) : null}

              <div className="profiles-row">
                <span className="profiles-count">{t('remote.sessions', { count: state.sessions })}</span>
                <button className="ghost" disabled={busy || state.sessions === 0} onClick={() => void run(() => window.aster.remote.disconnectAll())} type="button">
                  {t('remote.disconnectAll')}
                </button>
                <button className="ghost profiles-danger" disabled={busy} onClick={() => void run(() => window.aster.remote.turnOff())} type="button">
                  {t('remote.stop')}
                </button>
              </div>

              {currentProfile !== null ? <p className="profiles-status">{currentProfile.name}</p> : null}
            </>
          ) : null}

          <RemoteTunnelGroup
            enabled={state.enabled}
            busy={busy}
            tunnel={tunnel}
            hostname={hostname}
            tunnelToken={tunnelToken}
            hasTunnelToken={state.hasTunnelToken}
            copy={k}
            t={t}
            onTunnel={setTunnel}
            onHostname={setHostname}
            onToken={setTunnelToken}
            onSave={() =>
              void run(async () => {
                const next = await window.aster.remote.setTunnel({
                  tunnel,
                  hostname,
                  ...(tunnelToken === '' ? {} : { token: tunnelToken })
                })
                setTunnelToken('')
                return next
              })
            }
          />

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
