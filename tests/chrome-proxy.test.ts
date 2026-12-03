/**
 * @kind regression
 *
 * The Chrome-to-Aster proxy mapping. The two failures that matter: a shape this browser cannot apply
 * must be refused instead of approximated into "system" (a proxy that silently turns off), and the
 * bypass list must survive the round trip as hosts, not as one joined string.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { proxyConfigOf, proxySettingsOf } from '../src/main/extensions/chrome-proxy'
import { PROXY_DEFAULTS } from '../src/main/proxy'

test('fixed_servers becomes a host, a port and the bypass hosts', () => {
  const settings = proxySettingsOf({
    mode: 'fixed_servers',
    rules: {
      singleProxy: { scheme: 'http', host: 'proxy.test', port: 8080 },
      bypassList: ['localhost', '*.internal']
    }
  })
  assert.deepEqual(settings, {
    ...PROXY_DEFAULTS,
    mode: 'fixed',
    host: 'proxy.test',
    port: 8080,
    bypass: 'localhost;*.internal'
  })
  assert.deepEqual(proxyConfigOf(settings!), {
    mode: 'fixed_servers',
    rules: {
      singleProxy: { scheme: 'http', host: 'proxy.test', port: 8080 },
      bypassList: ['localhost', '*.internal']
    }
  })
})

test('pac, direct and system map both ways', () => {
  assert.equal(proxySettingsOf({ mode: 'pac_script', rules: { pacScript: { url: 'https://p.test/x.pac' } } })?.mode, 'pac')
  assert.deepEqual(proxySettingsOf({ mode: 'direct' }), { ...PROXY_DEFAULTS, mode: 'direct' })
  assert.deepEqual(proxyConfigOf({ ...PROXY_DEFAULTS, mode: 'pac', pacUrl: 'https://p.test/x.pac' }), {
    mode: 'pac_script',
    rules: { pacScript: { url: 'https://p.test/x.pac' } }
  })
  assert.deepEqual(proxyConfigOf({ ...PROXY_DEFAULTS, mode: 'system' }), { mode: 'system' })
})

test('a configuration the browser cannot apply is refused, not turned into "system"', () => {
  assert.equal(proxySettingsOf({ mode: 'fixed_servers', rules: {} }), null)
  assert.equal(
    proxySettingsOf({ mode: 'fixed_servers', rules: { singleProxy: { host: 'p.test', port: 0 } } }),
    null
  )
  assert.equal(proxySettingsOf({ mode: 'pac_script', rules: { pacScript: { url: 'file:///x.pac' } } }), null)
  assert.equal(proxySettingsOf({ mode: 'auto_detect' }), null, 'auto_detect has no Aster equivalent')
  assert.equal(proxySettingsOf(null), null)
  assert.equal(proxySettingsOf('direct'), null)
})
