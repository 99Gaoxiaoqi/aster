/**
 * @kind detection
 *
 * Proxy settings: what is valid, and what Electron is told.
 *
 * The rules here are the kind that fail silently in production: a configuration that is accepted but
 * unusable falls back to "direct", and a browser that quietly ignores its proxy looks exactly like a
 * browser whose proxy works. So every refusal is tested from both sides - the malformed input, and the
 * well-formed neighbour that must survive it.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PROXY_DEFAULTS,
  proxyProblem,
  proxyRules,
  sanitizeProxy,
  toElectronProxy
} from '../src/main/proxy.js'

test('the default is the system proxy, and it is always applicable', () => {
  assert.equal(PROXY_DEFAULTS.mode, 'system')
  assert.equal(proxyProblem(PROXY_DEFAULTS), null)
  assert.deepEqual(toElectronProxy(PROXY_DEFAULTS), { mode: 'system' })
})

test('direct is direct, and carries no leftovers', () => {
  const settings = sanitizeProxy({ mode: 'direct', host: 'proxy.example.com', port: 8080, pacUrl: 'http://x/p.pac' })
  assert.deepEqual(settings, { mode: 'direct', protocol: 'http', host: '', port: 0, pacUrl: '', bypass: '', webRtcPolicy: 'default' })
  assert.deepEqual(toElectronProxy(settings), { mode: 'direct' })
})

test('a fixed proxy needs a host and a port, and says which one is missing', () => {
  assert.equal(proxyProblem(sanitizeProxy({ mode: 'fixed', host: '', port: 8080 })), '请填写代理主机')
  assert.equal(proxyProblem(sanitizeProxy({ mode: 'fixed', host: 'proxy.example.com', port: 0 })), '端口必须在 1 到 65535 之间')
  assert.equal(proxyProblem(sanitizeProxy({ mode: 'fixed', host: 'proxy.example.com', port: 8080 })), null)
})

test('a host that carries its own port is accepted, and fills the port field', () => {
  const settings = sanitizeProxy({ mode: 'fixed', host: 'proxy.example.com:3128', port: 0 })
  assert.equal(settings.host, 'proxy.example.com')
  assert.equal(settings.port, 3128)
  assert.equal(proxyRules(settings), 'http=proxy.example.com:3128;https=proxy.example.com:3128')
})

test('a host that is not a host is refused rather than truncated into one', () => {
  for (const host of ['http://proxy.example.com', 'proxy example.com', 'proxy.example.com:99999', '']) {
    assert.equal(sanitizeProxy({ mode: 'fixed', host, port: 8080 }).host, '', `accepted: ${JSON.stringify(host)}`)
  }
})

test('an ipv6 host has to be bracketed, because the colon is already taken', () => {
  assert.equal(sanitizeProxy({ mode: 'fixed', host: '[2001:db8::1]', port: 8080 }).host, '[2001:db8::1]')
  assert.equal(sanitizeProxy({ mode: 'fixed', host: '2001:db8::1', port: 8080 }).host, '')
})

test('a pac url has to be http or https, and a file url is not a pac url', () => {
  assert.equal(sanitizeProxy({ mode: 'pac', pacUrl: 'http://example.com/proxy.pac' }).pacUrl, 'http://example.com/proxy.pac')
  assert.equal(sanitizeProxy({ mode: 'pac', pacUrl: 'file:///C:/proxy.pac' }).pacUrl, '')
  assert.equal(proxyProblem(sanitizeProxy({ mode: 'pac', pacUrl: '' })), '请填写 PAC 地址（http 或 https）')
})

test('switching mode clears the fields the new mode does not use', () => {
  const fixed = sanitizeProxy({ mode: 'fixed', host: 'proxy.example.com', port: 8080, pacUrl: 'http://x/p.pac' })
  assert.equal(fixed.pacUrl, '', 'a leftover pac url would come back on the next switch')
  const pac = sanitizeProxy({ mode: 'pac', pacUrl: 'http://x/p.pac', host: 'proxy.example.com', port: 8080 })
  assert.equal(pac.host, '')
  assert.equal(pac.port, 0)
})

test('bypass rules are normalised to commas and bounded', () => {
  assert.equal(sanitizeProxy({ mode: 'fixed', host: 'p.example.com', port: 1, bypass: ' a.com; b.com ,,' }).bypass, 'a.com,b.com')
  const many = Array.from({ length: 80 }, (_, i) => `h${i}.example.com`).join(',')
  const kept = sanitizeProxy({ mode: 'fixed', host: 'p.example.com', port: 1, bypass: many }).bypass.split(',')
  assert.equal(kept.length, 50)
})

test('an unusable configuration resolves to the system proxy instead of throwing', () => {
  // The app has to start. A browser that refuses to open because a proxy field is empty is worse than
  // one that starts unproxied.
  assert.deepEqual(toElectronProxy(sanitizeProxy({ mode: 'fixed', host: '', port: 0 })), { mode: 'system' })
  assert.deepEqual(toElectronProxy(sanitizeProxy({ mode: 'pac', pacUrl: '' })), { mode: 'system' })
})

test('bypass rules travel with the configuration only when there are some', () => {
  const none = toElectronProxy(sanitizeProxy({ mode: 'fixed', host: 'p.example.com', port: 8080 }))
  assert.equal('proxyBypassRules' in none, false)
  const some = toElectronProxy(sanitizeProxy({ mode: 'fixed', host: 'p.example.com', port: 8080, bypass: 'localhost' }))
  assert.equal(some.proxyBypassRules, 'localhost')
})

test('an unknown mode falls back to system rather than to something invented', () => {
  assert.equal(sanitizeProxy({ mode: 'socks5', host: 'p', port: 1 }).mode, 'system')
  assert.equal(sanitizeProxy(null).mode, 'system')
  assert.equal(sanitizeProxy('nonsense').mode, 'system')
})
