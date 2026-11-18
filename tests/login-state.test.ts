/**
 * @kind regression
 *
 * Two things are being defended here.
 *
 * The data one: a cookie value is a bearer token. If it reaches a verdict, a log line or a file, the login
 * it belongs to is no longer only the user's. The tests below pass real secret-looking values in and assert
 * they cannot be found in anything the module produces.
 *
 * The honesty one: this module must not claim "signed out" from the absence of evidence. Sites set cookies
 * lazily and signed-in sites can carry tracking cookies, so the third answer has to be reachable and obvious.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  describeVerdict,
  inferLoginState,
  redactCookies,
  type CookieMeta
} from '../src/main/login-state.js'

const NOW = 1_700_000_000
const cookie = (over: Partial<CookieMeta> = {}): CookieMeta => ({
  name: 'session',
  domain: '.example.com',
  expiresAt: NOW + 86_400,
  hostOnly: false,
  ...over
})

test('a cookie value never survives redaction, in any field or in the JSON', () => {
  const secret = 'eyJhbGciOiJIUzI1NiJ9.SECRET-SESSION-TOKEN'
  const raw = [{ name: 'session', domain: '.example.com', value: secret, expirationDate: NOW + 1000, path: '/' }]
  const redacted = redactCookies(raw)

  assert.equal(redacted.length, 1)
  assert.equal(JSON.stringify(redacted).includes(secret), false, 'the token is still reachable in the redacted data')
  assert.equal(Object.prototype.hasOwnProperty.call(redacted[0], 'value'), false, 'a value key survived')
})

test('the verdict and its log line carry no cookie value either', () => {
  const secret = 'SESSION-VALUE-MUST-NOT-LEAK'
  const verdict = inferLoginState(redactCookies([{ name: 'sid', domain: '.example.com', value: secret, expirationDate: NOW + 900_000 }]), NOW)
  assert.equal(JSON.stringify(verdict).includes(secret), false)
  assert.equal(describeVerdict(verdict).includes(secret), false)
})

test('no cookies at all is "unknown", because a site that sets none is not a signed-out site', () => {
  const verdict = inferLoginState([], NOW)
  assert.equal(verdict.state, 'unknown')
  assert.notEqual(verdict.state, 'signed-out', 'claiming signed-out here would be a guess presented as a fact')
})

test('cookies that all expired is still "unknown": that is history, not current state', () => {
  const verdict = inferLoginState([cookie({ expiresAt: NOW - 1000 })], NOW)
  assert.equal(verdict.state, 'unknown')
  assert.match(verdict.explanation, /过期/)
})

test('only tracking-shaped cookies is "unknown", and says so instead of guessing', () => {
  const verdict = inferLoginState([cookie({ name: '_ga' }), cookie({ name: 'ab_test' })], NOW)
  assert.equal(verdict.state, 'unknown')
  assert.match(verdict.explanation, /没有一个像是登录凭证/)
})

test('a long-lived auth cookie is signed-in with high confidence, and names the cookies it used', () => {
  const verdict = inferLoginState([cookie({ name: 'sessionid', expiresAt: NOW + 90 * 86_400 })], NOW)
  assert.equal(verdict.state, 'signed-in')
  assert.equal(verdict.confidence, 'high')
  assert.deepEqual(verdict.evidence.map((item) => item.name), ['sessionid'])
  assert.match(verdict.evidence[0]?.reason ?? '', /30 天/)
})

test('a session cookie is a live login but only low confidence, because closing the window ends it', () => {
  const verdict = inferLoginState([cookie({ name: 'JSESSIONID', expiresAt: null })], NOW)
  assert.equal(verdict.state, 'signed-in')
  assert.equal(verdict.confidence, 'low')
})

test('an expired auth cookie does not count as evidence', () => {
  const verdict = inferLoginState([cookie({ name: 'session', expiresAt: NOW - 1 })], NOW)
  assert.equal(verdict.state, 'unknown')
  assert.deepEqual(verdict.evidence, [])
})

test('the explanation tells the user how to refute it, rather than just asserting', () => {
  const verdict = inferLoginState([cookie({ name: 'auth_token', expiresAt: NOW + 90 * 86_400 })], NOW)
  assert.match(verdict.explanation, /开发者工具|DevTools|能看到这些名字/, 'a verdict without a way to check it is a claim')
})

test('redaction drops entries that cannot be identified, and keeps host-only information', () => {
  const redacted = redactCookies([
    { name: '', domain: '.example.com' },
    { domain: '.example.com' },
    'not a cookie',
    { name: 'sid', domain: 'example.com', hostOnly: true, path: '/' }
  ])
  assert.equal(redacted.length, 1)
  assert.equal(redacted[0]?.hostOnly, true, 'host-only matters when the cookie is copied, and it is not a secret')
  assert.equal(redacted[0]?.expiresAt, null, 'a missing expiry is a session cookie, not a zero timestamp')
})

test('a non-numeric expiry is treated as a session cookie rather than as 1970', () => {
  const redacted = redactCookies([{ name: 'sid', domain: '.example.com', expirationDate: 'soon' }])
  assert.equal(redacted[0]?.expiresAt, null)
})

test('the log line is stable enough to compare between runs', () => {
  const verdict = inferLoginState([cookie({ name: 'sid', expiresAt: NOW + 90 * 86_400 })], NOW)
  assert.equal(describeVerdict(verdict), 'signed-in/high [sid]')
  assert.equal(describeVerdict(inferLoginState([], NOW)), 'unknown/low')
})
