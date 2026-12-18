import test from 'node:test'
import assert from 'node:assert/strict'
import { PROXY_DEFAULTS, proxyRules, sanitizeProxy, toElectronProxy } from '../src/main/proxy'
import { proxyConfigOf, proxySettingsOf } from '../src/main/extensions/chrome-proxy'

test('fixed proxy protocols encode into Electron rules and survive sanitize', () => {
  for (const protocol of ['http', 'https', 'socks4', 'socks5'] as const) {
    const settings = sanitizeProxy({ mode: 'fixed', protocol, host: 'proxy.example', port: 1080 })
    assert.equal(settings.protocol, protocol)
    assert.equal(settings.host, 'proxy.example')
    assert.equal(settings.port, 1080)
    const config = toElectronProxy(settings)
    assert.equal(config.mode, 'fixed_servers')
    assert.match(config.proxyRules ?? '', protocol === 'http' ? /http=proxy\.example:1080/ : new RegExp(`^${protocol}://proxy\\.example:1080$`))
  }
})

test('an unknown proxy protocol does not become a different protocol', () => {
  assert.equal(sanitizeProxy({ mode: 'fixed', protocol: 'ftp', host: 'p', port: 1 }).protocol, 'http')
  assert.equal(sanitizeProxy({ mode: 'fixed', host: 'p', port: 1 }).protocol, 'http')
})

test('chrome.proxy round-trips SOCKS schemes and rejects an unknown scheme', () => {
  const settings = sanitizeProxy({ mode: 'fixed', protocol: 'socks5', host: 'socks.example', port: 1080, bypass: 'localhost' })
  const chrome = proxyConfigOf(settings) as { rules: { singleProxy: { scheme: string } } }
  assert.equal(chrome.rules.singleProxy.scheme, 'socks5')
  const back = proxySettingsOf(chrome)
  assert.equal(back?.protocol, 'socks5')
  assert.equal(back?.host, 'socks.example')
  assert.equal(back?.port, 1080)
  assert.equal(proxySettingsOf({ mode: 'fixed_servers', rules: { singleProxy: { scheme: 'ftp', host: 'x', port: 1 } } }), null)
})
