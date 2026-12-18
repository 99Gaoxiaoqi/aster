/**
 * `chrome.proxy.settings` values to and from Aster's own proxy settings.
 *
 * Kept as pure data mapping, separate from the shim, because the two failure modes worth testing are
 * both about data: a Chrome shape this browser cannot apply must be refused (not approximated into
 * "system", which would silently turn a proxy off), and a bypass list must round-trip as the "hosts
 * that skip the proxy", not as a single comma-joined string.
 */
import { PROXY_DEFAULTS } from '../proxy'

import type { ProxySettings } from '../../shared/types'

/** Aster's settings, in Chrome's `chrome.proxy.settings` value shape. */
export const proxyConfigOf = (settings: ProxySettings): Record<string, unknown> => {
  const bypassList = settings.bypass
    .split(/[;,]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
  if (settings.mode === 'direct') return { mode: 'direct' }
  if (settings.mode === 'pac') return { mode: 'pac_script', rules: { pacScript: { url: settings.pacUrl } } }
  if (settings.mode === 'fixed') {
    return {
      mode: 'fixed_servers',
      rules: {
        singleProxy: { scheme: settings.protocol, host: settings.host, port: settings.port },
        bypassList
      }
    }
  }
  return { mode: 'system' }
}

/**
 * Chrome's proxy value to Aster's settings, or null when it is not a configuration this browser can
 * apply. Null is refused rather than approximated.
 */
export const proxySettingsOf = (raw: unknown): ProxySettings | null => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as { mode?: unknown; rules?: Record<string, unknown>; pacScript?: unknown }
  if (record.mode === 'direct') return { ...PROXY_DEFAULTS, mode: 'direct' }
  if (record.mode === 'system') return { ...PROXY_DEFAULTS, mode: 'system' }
  if (record.mode === 'pac_script') {
    // Accept Chrome's standard top-level pacScript and the older nested form retained for saved values.
    const pac = (record.pacScript ?? record.rules?.['pacScript']) as { url?: unknown } | undefined
    const url = typeof pac?.url === 'string' ? pac.url : ''
    return /^https?:\/\//i.test(url) ? { ...PROXY_DEFAULTS, mode: 'pac', pacUrl: url } : null
  }
  if (record.mode === 'fixed_servers') {
    const rules = record.rules ?? {}
    const single = (rules['singleProxy'] ?? rules['proxyForHttp']) as
      | { scheme?: unknown; host?: unknown; port?: unknown }
      | undefined
    const host = typeof single?.host === 'string' ? single.host : ''
    const port = typeof single?.port === 'number' ? single.port : 0
    if (host === '' || !Number.isInteger(port) || port < 1 || port > 65535) return null
    const scheme = single?.scheme === 'https' || single?.scheme === 'socks4' || single?.scheme === 'socks5'
      ? single.scheme
      : single?.scheme === undefined || single.scheme === 'http'
        ? 'http'
        : null
    if (scheme === null) return null
    const bypass = Array.isArray(rules['bypassList'])
      ? rules['bypassList'].filter((entry): entry is string => typeof entry === 'string').join(';')
      : ''
    return { ...PROXY_DEFAULTS, mode: 'fixed', protocol: scheme, host, port, bypass }
  }
  return null
}
