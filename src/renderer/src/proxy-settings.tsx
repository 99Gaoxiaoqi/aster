/** Settings › Browsing › Proxy: the user's own baseline; an extension in charge can override it. */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { ProxySettings as ProxyConfig } from '../../shared/types'
import { useLanguage } from './use-i18n'
import { readableError } from './surface-error'
import { ResetDefaultButton, useResetDefaults } from './settings-reset'

const MODES = ['system', 'direct', 'fixed', 'pac'] as const
const PROTOCOLS = ['http', 'https', 'socks4', 'socks5'] as const

const text = (zh: boolean, zhText: string, enText: string): string => (zh ? zhText : enText)

export function ProxySettings(): ReactElement {
  const zh = useLanguage() === 'zh-CN'
  const { isDefault, refresh, announce } = useResetDefaults()
  const [value, setValue] = useState<ProxyConfig | null>(null)
  const [draft, setDraft] = useState<ProxyConfig | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let mounted = true
    void window.aster.proxy
      .read()
      .then((read) => {
        if (!mounted) return
        const next = read as ProxyConfig | null
        setValue(next)
        setDraft(next)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [])

  if (draft === null) return <section className="provider-section"><p className="settings-status">{text(zh, '正在读取代理设置…', 'Reading proxy settings…')}</p></section>

  const update = (patch: Partial<ProxyConfig>): void => setDraft({ ...draft, ...patch })
  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      const saved = (await window.aster.proxy.write(draft as unknown as Record<string, unknown>)) as ProxyConfig
      setValue(saved)
      setDraft(saved)
      setError(null)
      refresh()
    } catch (failure) {
      setError(text(zh, '保存失败：', 'Could not save: ') + readableError(failure))
    } finally {
      setBusy(false)
    }
  }
  const resetKey = async (key: string): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.aster.settings.resetKey(key)
      if (result === null) return
      setValue(result.proxy)
      setDraft(result.proxy)
      setError(null)
      announce('settings.resetItemDone')
      refresh()
    } catch (failure) {
      setError(text(zh, '保存失败：', 'Could not save: ') + readableError(failure))
    } finally {
      setBusy(false)
    }
  }

  const fixed = draft.mode === 'fixed'
  const pac = draft.mode === 'pac'
  return (
    <section aria-label={text(zh, '代理', 'Proxy')} data-settings-anchor="browsing.proxy" className="provider-section">
      <h3>{text(zh, '代理', 'Proxy')}</h3>
      <p className="settings-status">{text(zh, '代理适用于浏览器、网页和 agent 的网络请求。', 'Applies to browser pages and the agent network requests.')}</p>
      <div className="field">
        <span>{text(zh, '模式', 'Mode')}</span>
        <select aria-label={text(zh, '代理模式', 'Proxy mode')} disabled={busy} value={draft.mode} onChange={(event) => update({ mode: event.target.value as ProxyConfig['mode'] })}>
          {MODES.map((mode) => (
            <option key={mode} value={mode}>
              {mode === 'system' ? text(zh, '跟随系统', 'Use system') : mode === 'direct' ? text(zh, '直连', 'Direct') : mode === 'fixed' ? text(zh, '固定代理', 'Fixed proxy') : 'PAC'}
            </option>
          ))}
        </select>
        {!isDefault('proxy.mode', draft.mode) ? <ResetDefaultButton disabled={busy} onReset={() => resetKey('proxy.mode')} /> : null}
      </div>
      {fixed ? (
        <>
          <div className="field">
            <span>{text(zh, '协议', 'Protocol')}</span>
            <select aria-label={text(zh, '代理协议', 'Proxy protocol')} disabled={busy} value={draft.protocol} onChange={(event) => update({ protocol: event.target.value as ProxyConfig['protocol'] })}>
              {PROTOCOLS.map((protocol) => <option key={protocol} value={protocol}>{protocol}</option>)}
            </select>
            {!isDefault('proxy.protocol', draft.protocol) ? <ResetDefaultButton disabled={busy} onReset={() => resetKey('proxy.protocol')} /> : null}
          </div>
          <div className="field">
            <span>{text(zh, '主机', 'Host')}</span>
            <input aria-label={text(zh, '代理主机', 'Proxy host')} disabled={busy} value={draft.host} onChange={(event) => update({ host: event.target.value })} />
            {!isDefault('proxy.host', draft.host) ? <ResetDefaultButton disabled={busy} onReset={() => resetKey('proxy.host')} /> : null}
          </div>
          <div className="field">
            <span>{text(zh, '端口', 'Port')}</span>
            <input aria-label={text(zh, '代理端口', 'Proxy port')} disabled={busy} inputMode="numeric" value={draft.port === 0 ? '' : String(draft.port)} onChange={(event) => update({ port: Number(event.target.value) || 0 })} />
            {!isDefault('proxy.port', draft.port) ? <ResetDefaultButton disabled={busy} onReset={() => resetKey('proxy.port')} /> : null}
          </div>
        </>
      ) : null}
      {pac ? (
        <div className="field field-wide">
          <span>{text(zh, 'PAC 地址', 'PAC URL')}</span>
          <input aria-label={text(zh, 'PAC 地址', 'PAC URL')} disabled={busy} value={draft.pacUrl} onChange={(event) => update({ pacUrl: event.target.value })} />
          {!isDefault('proxy.pacUrl', draft.pacUrl) ? <ResetDefaultButton disabled={busy} onReset={() => resetKey('proxy.pacUrl')} /> : null}
        </div>
      ) : null}
      {fixed ? (
        <div className="field field-wide">
          <span>{text(zh, '跳过以下主机', 'Bypass hosts')}</span>
          <input aria-label={text(zh, '代理跳过列表', 'Proxy bypass')} disabled={busy} value={draft.bypass} onChange={(event) => update({ bypass: event.target.value })} />
          {!isDefault('proxy.bypass', draft.bypass) ? <ResetDefaultButton disabled={busy} onReset={() => resetKey('proxy.bypass')} /> : null}
        </div>
      ) : null}
      <div className="provider-actions">
        <button className="primary" disabled={busy || value === null} onClick={() => void save()} type="button">{text(zh, '保存', 'Save')}</button>
      </div>
      {error !== null ? <p className="chat-error" role="alert">{error}</p> : null}
    </section>
  )
}
