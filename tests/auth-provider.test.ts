import test from 'node:test'
import assert from 'node:assert/strict'
import { canAnswerAuth, chromeAuthDetails, matchesPattern, mayProvideAuth } from '../src/main/extensions/auth-provider'

test('webRequest auth needs both webRequest and an auth permission', () => {
  assert.equal(mayProvideAuth({ permissions: ['webRequest'] }), false)
  assert.equal(mayProvideAuth({ permissions: ['webRequest', 'webRequestAuthProvider'] }), true)
  assert.equal(mayProvideAuth({ permissions: ['webRequest', 'webRequestBlocking'] }), true)
})

test('host patterns decide which extension may answer, and all_urls spans http', () => {
  assert.equal(matchesPattern('https://example.test/a?b=1', '<all_urls>'), true)
  assert.equal(matchesPattern('https://api.example.test/v1', 'https://*.example.test/*'), true)
  assert.equal(matchesPattern('https://example.test/a', 'https://other.test/*'), false)
  assert.equal(matchesPattern('file:///tmp/x', '<all_urls>'), true)
  assert.equal(canAnswerAuth({ permissions: ['webRequest', 'webRequestAuthProvider', 'https://*.example.test/*'] }, 'https://a.example.test/'), true)
  assert.equal(canAnswerAuth({ permissions: ['webRequest', 'webRequestAuthProvider', 'https://*.example.test/*'] }, 'https://else.test/'), false)
})

test('chrome auth details expose no credentials and include the challenge', () => {
  const details = chromeAuthDetails('wr-1', {
    url: 'https://x.test/',
    isProxy: true,
    status: 407,
    scheme: 'basic',
    host: 'proxy.example',
    port: 3128,
    realm: 'corp',
    firstAuthAttempt: true
  }, 7, 1234)
  assert.equal(details.requestId, 'wr-1')
  assert.equal(details.url, 'https://x.test/')
  assert.deepEqual(details.challenger, { host: 'proxy.example', port: 3128 })
  assert.equal(details.isProxy, true)
  assert.equal(details.tabId, 7)
  assert.equal(JSON.stringify(details).includes('password'), false)
})
