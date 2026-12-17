/**
 * @kind regression
 *
 * Wire-level checks for the P0-2 bundle: frame preload registration and subframe coverage, the Chrome UA
 * used by fetch_page, the app fallback UA, and the three-level WebRTC IP handling policy.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { pageFetchUserAgent } from '../src/agent/fetch-page.js'
import { installPageIdentityPreload, PAGE_IDENTITY_PRELOAD_ID, type PreloadSession } from '../src/main/page-identity-preload.js'
import { PROXY_DEFAULTS, sanitizeProxy } from '../src/main/proxy.js'
import { chromeIdentityArguments, chromeIdentityLanguagesFromArgv } from '../src/shared/chrome-identity.js'
import { applyWebRtcPolicy, DEFAULT_WEBRTC_POLICY, sanitizeWebRtcPolicy } from '../src/shared/webrtc-policy.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const source = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

test('the frame identity preload is registered once per session with type frame', () => {
  const calls: Array<{ id: string; type: string; filePath: string }> = []
  const session: PreloadSession = {
    registerPreloadScript: (script) => {
      calls.push(script)
      return script.id
    }
  }
  assert.equal(installPageIdentityPreload(session, '/tmp/out/preload/page-identity.js'), true)
  assert.equal(installPageIdentityPreload(session, '/tmp/out/preload/page-identity.js'), false)
  assert.deepEqual(calls, [{ id: PAGE_IDENTITY_PRELOAD_ID, type: 'frame', filePath: '/tmp/out/preload/page-identity.js' }])
})

test('tab views enable subframe preloads and carry the locale tags as argv', () => {
  const manager = source('src/main/browser-manager.ts')
  assert.match(manager, /nodeIntegrationInSubFrames: true/)
  assert.match(manager, /additionalArguments: chromeIdentityArguments\(\)/)
  assert.doesNotMatch(manager, /executeJavaScript\(identitySource/)
  assert.match(source('electron.vite.config.ts'), /'page-identity': resolve\('src\/preload\/page-identity-frame\.ts'\)/)
  assert.match(source('src/main/net.ts'), /installPageIdentityPreload\(target\)/)
  assert.match(source('src/main/net.ts'), /app\.on\('web-contents-created'/)
  assert.match(source('src/main/net.ts'), /applyWebRtcPolicy\(webContents\.getAllWebContents\(\)/)
  assert.match(source('src/main/net.ts'), /app\.userAgentFallback = identity/)
  assert.match(source('src/main/agent-host.ts'), /ASTER_BROWSER_UA: app\.userAgentFallback/)
  assert.match(source('src/preload/page.ts'), /isMainFrame === false/)
})

test('applyBrowserIdentity reads the engine UA before changing the app fallback', () => {
  const net = source('src/main/net.ts')
  const start = net.indexOf('function applyBrowserIdentity')
  const end = net.indexOf('function applyUserAgentFallback', start)
  assert.ok(start >= 0 && end > start, 'applyBrowserIdentity must stay locatable in net.ts')
  const body = net.slice(start, end)
  const readAt = body.indexOf('const currentUserAgent = target.getUserAgent()')
  const fallbackAt = body.indexOf('applyUserAgentFallback()')
  assert.ok(readAt >= 0, 'the engine UA must be captured before the session identity is compared')
  assert.ok(fallbackAt > readAt, 'app.userAgentFallback must change only after the engine UA was read')
})
test('the language argv helper round-trips and ignores empty input', () => {
  assert.deepEqual(chromeIdentityArguments([]), [])
  assert.deepEqual(chromeIdentityArguments(['zh-CN', 'zh', 'en']), ['--aster-identity-languages=zh-CN,zh,en'])
  assert.deepEqual(chromeIdentityLanguagesFromArgv(['--other', '--aster-identity-languages=zh-CN,zh,en']), ['zh-CN', 'zh', 'en'])
  assert.deepEqual(chromeIdentityLanguagesFromArgv(['--other']), [])
})

test('fetch_page sends the reduced Chrome UA, never Electron or Aster', () => {
  const electronUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Aster/0.43.5 Chrome/156.0.8078.100 Electron/45.3.0 Safari/537.36'
  const stockUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
  assert.equal(pageFetchUserAgent(electronUa), stockUa)
  assert.equal(pageFetchUserAgent(stockUa), stockUa)
  const fallback = pageFetchUserAgent('', '156.0.8078.100', 'win32', 'x64')
  assert.equal(fallback, stockUa)
  assert.doesNotMatch(fallback, /Electron|Aster/)
  assert.equal(pageFetchUserAgent('', '156.0.8078.100', 'darwin', 'arm64'),
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36')
})

test('WebRTC policy accepts three levels and falls back to default for anything else', () => {
  for (const policy of ['default', 'default_public_interface_only', 'disable_non_proxied_udp'] as const) {
    assert.equal(sanitizeWebRtcPolicy(policy), policy)
  }
  assert.equal(DEFAULT_WEBRTC_POLICY, 'default')
  assert.equal(sanitizeWebRtcPolicy(undefined), 'default')
  assert.equal(sanitizeWebRtcPolicy('unsupported'), 'default')
  assert.equal(PROXY_DEFAULTS.webRtcPolicy, 'default')
  assert.equal(sanitizeProxy({ mode: 'direct', webRtcPolicy: 'disable_non_proxied_udp' }).webRtcPolicy, 'disable_non_proxied_udp')
  assert.equal(sanitizeProxy({ mode: 'direct', webRtcPolicy: 'bogus' }).webRtcPolicy, 'default')
})

test('applyWebRtcPolicy updates live targets and skips destroyed ones', () => {
  const seen: Array<{ id: string; policy: string }> = []
  const target = (id: string, destroyed: boolean) => ({
    isDestroyed: () => destroyed,
    setWebRTCIPHandlingPolicy: (policy: 'default' | 'default_public_interface_only' | 'disable_non_proxied_udp') => {
      seen.push({ id, policy })
    }
  })
  const updated = applyWebRtcPolicy([target('a', false), target('b', true), target('c', false)], 'disable_non_proxied_udp')
  assert.equal(updated, 2)
  assert.deepEqual(seen, [
    { id: 'a', policy: 'disable_non_proxied_udp' },
    { id: 'c', policy: 'disable_non_proxied_udp' }
  ])
})
