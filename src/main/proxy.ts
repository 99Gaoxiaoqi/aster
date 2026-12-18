/**
 * Proxy configuration, as data and as the config Electron wants.
 *
 * Two jobs, kept apart from the window on purpose:
 *
 *   what a valid configuration is - a host that is a host, a port that is a port, a PAC url that is
 *   an http(s) url. Anything that fails is refused when it is written rather than when it is applied,
 *   because a proxy that silently falls back to "direct" is indistinguishable from a proxy that works.
 *
 *   how that becomes a `ProxyConfig` - which is a one-way mapping with three cases and a system
 *   default. Keeping it pure means the mapping can be tested without a session.
 *
 * The mode names are the ones Chromium uses (`system`, `direct`, `fixed_servers`, `pac_script`)
 * except for `fixed`, which is `fixed_servers` spelled the way a person would say it.
 */

import { DEFAULT_WEBRTC_POLICY, sanitizeWebRtcPolicy, type WebRtcPolicy } from '../shared/webrtc-policy'

export type ProxyMode = 'system' | 'direct' | 'fixed' | 'pac'
export type ProxyProtocol = 'http' | 'https' | 'socks4' | 'socks5'

export interface ProxySettings {
  readonly mode: ProxyMode
  /** For `fixed`: the protocol Electron should speak to the proxy. */
  readonly protocol: ProxyProtocol
  /** For `fixed`: host or host:port. Empty means "use `port`". */
  readonly host: string
  /** For `fixed`. 1–65535, or 0 when the host already carries its port. */
  readonly port: number
  /** For `pac`: an http(s) url that answers with a proxy-configuration script. */
  readonly pacUrl: string
  /** Hosts that skip the proxy entirely; comma or semicolon separated. */
  readonly bypass: string
  /** WebRTC IP handling attached to every webContents. */
  readonly webRtcPolicy: WebRtcPolicy
}

export const PROXY_DEFAULTS: ProxySettings = {
  mode: 'system',
  protocol: 'http',
  host: '',
  port: 0,
  pacUrl: '',
  bypass: '',
  webRtcPolicy: DEFAULT_WEBRTC_POLICY
}

const MAX_HOST = 255
const MAX_PAC = 2048
const MAX_BYPASS = 1024

/** A host is a hostname, an IPv4 address, or a bracketed IPv6 address. */
const isHost = (value: string): boolean => {
  if (value.length === 0 || value.length > MAX_HOST) return false
  if (/\s/.test(value)) return false
  if (value.startsWith('[')) return /^\[[0-9a-f:.]+\]$/i.test(value)
  return /^[a-z0-9.-]+$/i.test(value)
}

/** `proxy.example.com:8080` is a host that already carries its port; both forms are accepted. */
const splitHostPort = (value: string): { host: string; port: number } | null => {
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(value.trim())
  if (match === null) return null
  const host = match[1] ?? ''
  const port = match[2] === undefined ? 0 : Number(match[2])
  if (!isHost(host)) return null
  if (match[2] !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) return null
  return { host, port }
}

const cleanBypass = (value: string): string =>
  value
    .split(/[,;]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && !/\s/.test(entry))
    .slice(0, 50)
    .join(',')
    .slice(0, MAX_BYPASS)

/**
 * Keep a configuration only when it can act on.
 *
 * The mode is checked against the four this app offers, and the fields the mode does not use are
 * cleared: a `fixed` host left behind in `pac` mode is a value the user cannot see and the next
 * switch would silently resurrect.
 */
export const sanitizeProxy = (raw: unknown): ProxySettings => {
  if (raw === null || typeof raw !== 'object') return { ...PROXY_DEFAULTS }
  const source = raw as Record<string, unknown>
  const mode: ProxyMode =
    source.mode === 'direct' || source.mode === 'fixed' || source.mode === 'pac' ? source.mode : 'system'
  const protocol: ProxyProtocol =
    source.protocol === 'https' || source.protocol === 'socks4' || source.protocol === 'socks5'
      ? source.protocol
      : 'http'

  const bypass = typeof source.bypass === 'string' ? cleanBypass(source.bypass) : ''
  const webRtcPolicy = sanitizeWebRtcPolicy(source.webRtcPolicy)

  if (mode === 'fixed') {
    const typed = typeof source.host === 'string' ? splitHostPort(source.host) : null
    const fallbackPort = typeof source.port === 'number' && Number.isFinite(source.port) ? Math.round(source.port) : 0
    const host = typed?.host ?? ''
    const port = typed !== null && typed.port !== 0 ? typed.port : fallbackPort >= 1 && fallbackPort <= 65535 ? fallbackPort : 0
    return { mode, protocol, host, port, pacUrl: '', bypass, webRtcPolicy }
  }

  if (mode === 'pac') {
    const url = typeof source.pacUrl === 'string' ? source.pacUrl.trim().slice(0, MAX_PAC) : ''
    const usable = /^https?:\/\/\S+$/i.test(url)
    return { mode, protocol, host: '', port: 0, pacUrl: usable ? url : '', bypass, webRtcPolicy }
  }

  return { mode, protocol, host: '', port: 0, pacUrl: '', bypass, webRtcPolicy }
}

/**
 * Whether the configuration can be applied at all.
 *
 * `system` and `direct` always can. `fixed` needs a host and a port (one of them may come from the
 * host string). `pac` needs a url. Returning the reason rather than a boolean lets the settings
 * surface say which field is wrong instead of greying a button.
 */
export const proxyProblem = (settings: ProxySettings): string | null => {
  if (settings.mode === 'system' || settings.mode === 'direct') return null
  if (settings.mode === 'pac') {
    if (settings.pacUrl === '') return '请填写 PAC 地址（http 或 https）'
    return null
  }
  if (settings.host === '') return '请填写代理主机'
  if (settings.port < 1 || settings.port > 65535) return '端口必须在 1 到 65535 之间'
  return null
}

/** What Electron calls each mode. */
export const proxyRules = (settings: ProxySettings): string => {
  if (settings.mode !== 'fixed') return ''
  // Chromium's single-proxy form carries the proxy scheme in the URL. The plain HTTP form keeps
  // the historical explicit all-web-schemes spelling used by this app.
  if (settings.protocol !== 'http') return `${settings.protocol}://${settings.host}:${settings.port}`
  return `http=${settings.host}:${settings.port};https=${settings.host}:${settings.port}`
}

export interface ElectronProxyConfig {
  readonly mode: 'system' | 'direct' | 'fixed_servers' | 'pac_script'
  readonly proxyRules?: string
  readonly pacScript?: string
  readonly proxyBypassRules?: string
}

/**
 * The configuration to hand to `session.setProxy`.
 *
 * An unusable configuration resolves to the system setting rather than throwing: the app has to start,
 * and a browser that refuses to open because a proxy field is empty is worse than one that starts
 * unproxied and says so.
 */
export const toElectronProxy = (settings: ProxySettings): ElectronProxyConfig => {
  if (proxyProblem(settings) !== null) return { mode: 'system' }
  if (settings.mode === 'direct') return { mode: 'direct' }
  if (settings.mode === 'pac') return { mode: 'pac_script', pacScript: settings.pacUrl }
  if (settings.mode === 'fixed') {
    const config: ElectronProxyConfig = { mode: 'fixed_servers', proxyRules: proxyRules(settings) }
    return settings.bypass === '' ? config : { ...config, proxyBypassRules: settings.bypass }
  }
  return { mode: 'system' }
}
