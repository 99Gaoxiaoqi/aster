/**
 * @kind detection
 *
 * Sign-in tracking's decisions: which cookies count, when a sign-in is expiring, which rows want a
 * renewal, when a change deserves a notification, and what the blank-session comparison proves.
 *
 * The hidden-window probe itself is exercised in the CDP pass against a real signed-in site; these
 * tests cover the parts where a wrong answer is silent on screen.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  EXPIRING_MS,
  RENEW_AFTER_MS,
  authRows,
  byNeed,
  expiryMsOf,
  liveAuthCookies,
  movedExpiry,
  nextMissed,
  noticeFor,
  renewalDue,
  signInStateOf
} from '../src/main/signins-rules.js'
import { identityStillShown, identityTokens, uniqueIdentity, whoOf } from '../src/main/signin-identity.js'
import { SignInsStore, readSignIns } from '../src/main/signins-store.js'
import type { SignInRow } from '../src/shared/signins.js'

const now = 1_700_000_000_000

const cookie = (name: string, expiresInSeconds: number | null) => ({
  name,
  domain: 'example.com',
  expiresAt: expiresInSeconds === null ? null : Math.floor(now / 1000) + expiresInSeconds,
  hostOnly: false
})

test('only live, auth-looking cookies carry a sign-in', () => {
  const live = liveAuthCookies(
    [cookie('sessionid', 3600), cookie('_ga', 3600), cookie('token', -10)],
    Math.floor(now / 1000)
  )
  assert.deepEqual(live.map((entry) => entry.name), ['sessionid'])
  const rows = authRows(live)
  assert.deepEqual(rows, [{ name: 'sessionid', domain: 'example.com', expiresAt: live[0]?.expiresAt }])
})

test('an end within a day is expiring; no cookie is unknown until two misses', () => {
  assert.equal(signInStateOf(1, now + 60_000, 0, now), 'expiring')
  assert.equal(signInStateOf(1, now + EXPIRING_MS + 60_000, 0, now), 'signedIn')
  assert.equal(signInStateOf(0, null, 0, now), 'unknown')
  assert.equal(signInStateOf(0, null, 1, now), 'unknown')
  assert.equal(signInStateOf(0, null, 2, now), 'signedOut')
  assert.equal(nextMissed(1, false), 2)
  assert.equal(nextMissed(2, false), 2)
  assert.equal(nextMissed(2, true), 0)
})

test('a cookie end that moved forward is what makes a sign-in sliding', () => {
  assert.equal(movedExpiry(now, now + 120_000), true)
  assert.equal(movedExpiry(now, now + 30_000), false)
  assert.equal(movedExpiry(null, now + 120_000), false)
  assert.equal(expiryMsOf([{ name: 'a', domain: 'x', expiresAt: null }]), null)
  assert.equal(
    expiryMsOf([
      { name: 'a', domain: 'x', expiresAt: Math.floor(now / 1000) + 10 },
      { name: 'b', domain: 'x', expiresAt: Math.floor(now / 1000) + 5 }
    ]),
    (Math.floor(now / 1000) + 5) * 1000
  )
})

const row = (patch: Partial<SignInRow> = {}): SignInRow => ({
  site: 'example.com',
  url: 'https://example.com/',
  title: 'Example',
  addedAt: now,
  since: now,
  auth: [],
  identity: [],
  who: null,
  heldIn: null,
  keepAlive: true,
  lastVisitAt: now,
  lastRenewedAt: null,
  lastCheckedAt: null,
  testUrl: null,
  seenAt: now,
  missed: 0,
  slides: null,
  state: 'signedIn',
  expiresAt: now + 7 * 24 * 3600_000,
  ...patch
})

test('renewal waits for a sliding sign-in and skips a fixed one', () => {
  assert.equal(renewalDue(row({ slides: true, lastVisitAt: now - RENEW_AFTER_MS - 1 }), now, false, false), true)
  assert.equal(renewalDue(row({ slides: true, lastVisitAt: now - RENEW_AFTER_MS - 1 }), now, true, false), false)
  assert.equal(renewalDue(row({ slides: true, lastVisitAt: now - RENEW_AFTER_MS - 1 }), now, false, true), false)
  assert.equal(renewalDue(row({ slides: false, lastVisitAt: now - RENEW_AFTER_MS - 1 }), now, false, false), false)
  // Ending soon is refreshed even on battery; a recent attempt is not repeated.
  assert.equal(renewalDue(row({ slides: true, expiresAt: now + 60_000 }), now, false, true), true)
  assert.equal(
    renewalDue(row({ slides: true, expiresAt: now + 60_000, lastRenewedAt: now - 60_000 }), now, false, false),
    false
  )
  assert.equal(renewalDue(row({ state: 'expiring', expiresAt: now + 60_000 }), now, false, false), false)
})

test('news is only a sign-in getting worse, and never about the site on screen', () => {
  assert.equal(noticeFor('signedIn', 'expiring', false), 'expiring')
  assert.equal(noticeFor('signedIn', 'signedOut', false), 'ended')
  assert.equal(noticeFor('expiring', 'signedOut', false), 'ended')
  assert.equal(noticeFor('expiring', 'signedOut', true), null)
  assert.equal(noticeFor('unknown', 'signedOut', false), null)
  assert.equal(noticeFor('signedIn', 'signedIn', false), null)
})

test('the list puts what needs attention first', () => {
  const rows = [
    row({ site: 'b.com', state: 'signedOut' }),
    row({ site: 'a.com', state: 'expiring' }),
    row({ site: 'c.com', state: 'unknown' }),
    row({ site: 'd.com', state: 'signedIn' })
  ]
  assert.deepEqual(rows.sort(byNeed).map((entry) => entry.site), ['a.com', 'd.com', 'c.com', 'b.com'])
})

test('only what the user sees and the blank session does not is identity', () => {
  assert.deepEqual(identityTokens(['  Alice  ', 42, 'Alice', 'x']), ['Alice'])
  const unique = uniqueIdentity(
    ['Example', 'Alice', 'Sign out', 'my account', '/u/alice'],
    ['Example', 'Sign in', 'my account', '/static/logo.svg']
  )
  assert.deepEqual(unique, ['Alice', 'Sign out', '/u/alice'])
  assert.equal(identityStillShown(['alice', 'other'], ['ALICE']), true)
  assert.equal(identityStillShown(['other'], ['ALICE']), false)
  assert.equal(whoOf(['/u/alice', 'Alice']), 'Alice')
})

test('a stored row cannot carry a cookie value, and round-trips through its file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-signins-'))
  try {
    const file = join(dir, 'signins.json')
    const parsed = readSignIns({
      sites: [
        {
          site: 'example.com',
          url: 'https://example.com/',
          title: 'Example',
          addedAt: now,
          auth: [{ name: 'sid', domain: '.example.com', expiresAt: 123, value: 'SECRET' }],
          identity: ['Alice'],
          ignored: true
        }
      ],
      ignored: ['ignored.com']
    })
    assert.equal(parsed.sites[0]?.site, 'example.com')
    assert.equal(parsed.sites[0]?.auth.length, 1)
    const store = new SignInsStore(file)
    store.set(parsed)
    assert.equal(store.get().sites[0]?.identity[0], 'Alice')
    const text = readFileSync(file, 'utf8')
    assert.ok(!text.includes('SECRET'), 'a cookie value reached the file')
    assert.ok(text.includes('sid'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
