/**
 * @kind regression
 *
 * The sign-in list's decisions without a browser: what a site is, when its state is out rather than
 * unknown, when a scan should visit it, when the person should be told, and - the one that must never
 * regress - that a cookie's value cannot reach the file or a row.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  EXPIRING_MS,
  MISSES_OUT,
  endOf,
  dueForRenewal,
  homeOf,
  identityOf,
  looksLikeSignIn,
  notificationFor,
  renewalSlides,
  sanitizeSignInFile,
  showsYou,
  signInCookiesOf,
  signInState,
  siteOf,
  type SignInRow,
  type SignInSite
} from '../src/shared/signins.js'
import { SignInsStore } from '../src/main/signins-store.js'

const NOW = 1_700_000_000_000
const DAY = 86_400_000

const site = (over: Partial<SignInSite> = {}): SignInSite => ({
  site: 'example.com',
  url: 'https://example.com/',
  title: 'Example',
  addedAt: NOW - 30 * DAY,
  since: NOW - 30 * DAY,
  testUrl: 'https://example.com/',
  identity: ['me@example.com'],
  who: 'me@example.com',
  auth: [{ name: 'sid', domain: '.example.com', path: '/' }],
  heldIn: 'cookies',
  slides: true,
  keepAlive: true,
  lastVisit: NOW - DAY,
  lastRenewed: NOW - DAY,
  checkedAt: NOW - DAY,
  seenAt: NOW - DAY,
  missed: 0,
  ...over
})

const jar = (over: Partial<{ name: string; value: string; session: boolean; expirationDate: number; httpOnly: boolean }> = {}): Array<{
  name: string
  value?: string
  domain: string
  path: string
  session?: boolean
  expirationDate?: number
  httpOnly?: boolean
}> => [{ name: 'sid', value: 'secret-value', domain: '.example.com', path: '/', expirationDate: NOW / 1000 + 30 * 86400, ...over }]

test('a site is its registrable domain, with subdomains and private hosts kept distinct', () => {
  assert.equal(siteOf('https://www.zhihu.com/question/1'), 'zhihu.com')
  assert.equal(siteOf('https://news.bbc.co.uk/x'), 'bbc.co.uk')
  assert.equal(siteOf('https://mp.weixin.qq.com/a'), 'mp.weixin.qq.com')
  assert.equal(siteOf('localhost'), 'localhost')
  assert.equal(siteOf(''), '')
})

test('sign-in pages are recognised on their own hosts and on providers', () => {
  assert.equal(looksLikeSignIn('https://example.com/login'), true)
  assert.equal(looksLikeSignIn('https://passport.example.com/'), true)
  assert.equal(looksLikeSignIn('https://accounts.google.com/o/oauth2/auth'), true)
  assert.equal(looksLikeSignIn('https://example.com/article'), false)
  assert.equal(looksLikeSignIn('aster://settings'), false)
})

test('a sign-in is unknown until a page has shown who you are', () => {
  assert.equal(signInState(site({ identity: [], heldIn: null }), jar(), NOW).state, 'unknown')
  assert.equal(signInState(site({ identity: [], heldIn: 'cookies' }), jar(), NOW).state, 'unknown')
})

test('cookies gone, ended, or two misses: out; otherwise in', () => {
  assert.equal(signInState(site(), jar(), NOW).state, 'signedIn')
  assert.equal(signInState(site(), [], NOW).state, 'signedOut', 'no cookies at all is out')
  assert.equal(signInState(site(), jar({ expirationDate: NOW / 1000 - 10 }), NOW).state, 'signedOut', 'an ended cookie is out')
  assert.equal(signInState(site({ missed: MISSES_OUT }), jar(), NOW).state, 'signedOut', 'two misses settle it')
  assert.equal(signInState(site({ missed: MISSES_OUT - 1 }), jar(), NOW).state, 'signedIn', 'one miss is not out')
})

test('an end within a day is expiring only when a visit cannot move it', () => {
  const soon = jar({ expirationDate: (NOW + EXPIRING_MS / 2) / 1000 })
  assert.equal(signInState(site({ slides: false }), soon, NOW).state, 'expiring')
  assert.equal(signInState(site({ slides: true }), soon, NOW).state, 'signedIn')
  assert.equal(signInState(site({ slides: null }), soon, NOW).state, 'signedIn')
})

test('the first cookie end is the sign-in end; a session cookie does not invent one', () => {
  const auth = [{ name: 'a', domain: '.example.com', path: '/' }, { name: 'b', domain: '.example.com', path: '/' }]
  assert.equal(endOf(auth, [{ name: 'a', domain: '.example.com', path: '/', expirationDate: 200 }, { name: 'b', domain: '.example.com', path: '/', expirationDate: 100 }]), 100_000)
  assert.equal(endOf(auth, [{ name: 'a', domain: '.example.com', path: '/', session: true }]), null)
})

test('the sign-in cookies prefer what was seen, then what was known, then lasting script-proof ones', () => {
  const cookies = [
    { name: 'sid', value: 'v', domain: '.example.com', path: '/', httpOnly: true, expirationDate: 100 },
    { name: 'theme', value: 'dark', domain: '.example.com', path: '/', expirationDate: 100 },
    { name: '_ga', value: 't', domain: '.example.com', path: '/', expirationDate: 100 }
  ]
  const seen = signInCookiesOf(cookies, new Set(['sid\u0000.example.com\u0000/', 'theme\u0000.example.com\u0000/']))
  assert.deepEqual(seen.auth.map((cookie) => cookie.name), ['sid'], 'a script-proof cookie is preferred')
  assert.equal(seen.heldIn, 'cookies')

  assert.deepEqual(signInCookiesOf(cookies, null, [{ name: 'theme', domain: '.example.com', path: '/' }]).auth.map((cookie) => cookie.name), ['theme'])
  assert.deepEqual(signInCookiesOf([], null, []), { auth: [], heldIn: 'elsewhere' }, 'no cookie means the sign-in is elsewhere')
  assert.equal(signInCookiesOf(cookies, null).auth.some((cookie) => cookie.name === '_ga'), false, 'analytics is never a sign-in')
})

test('identity is what is yours twice and never in the blank session', () => {
  assert.deepEqual(identityOf(['me@example.com', 'Example User', 'everyone'], ['me@example.com', 'Example User'], ['everyone']), ['me@example.com', 'Example User'])
  assert.equal(showsYou(['other', 'me@example.com'], ['me@example.com']), true)
  assert.equal(showsYou(['other'], ['me@example.com']), false)
})

test('a renewal visit that moved the end says it slides; a fixed end stays fixed', () => {
  assert.equal(renewalSlides(NOW, NOW + DAY, 'in', NOW, null), true)
  assert.equal(renewalSlides(NOW + EXPIRING_MS / 2, NOW + EXPIRING_MS / 2, 'in', NOW, null), false)
  assert.equal(renewalSlides(null, null, 'unknown', NOW, true), true, 'an unknown look keeps what was known')
})

test('a scan visits only kept, closed, signed-in sites that are due', () => {
  const rows = new Map<string, SignInRow>([
    ['example.com', { ...site(), state: 'signedIn', expires: NOW + 10 * DAY }]
  ])
  const due = dueForRenewal([site()], (key) => rows.get(key), new Set(), NOW, false)
  assert.equal(due.length, 1)
  assert.equal(dueForRenewal([site()], (key) => rows.get(key), new Set(['example.com']), NOW, false).length, 0, 'on screen is not visited')
  assert.equal(dueForRenewal([site({ lastVisit: NOW })], (key) => rows.get(key), new Set(), NOW, false).length, 0, 'recently visited is not due')
  assert.equal(dueForRenewal([site({ keepAlive: false })], (key) => rows.get(key), new Set(), NOW, false).length, 0, 'removed from renewal')
  const ending = new Map<string, SignInRow>([
    ['example.com', { ...site(), state: 'signedIn', expires: NOW + EXPIRING_MS / 2 }]
  ])
  assert.equal(dueForRenewal([site({ lastVisit: NOW })], (key) => ending.get(key), new Set(), NOW, true).length, 1, 'an ending slide is renewed even on battery')
})

test('news is only a worsening state, once, and never for a site on screen', () => {
  const row: SignInRow = { ...site(), state: 'signedOut', expires: null }
  assert.equal(notificationFor(row, 'signedIn', false, false), 'signedOut')
  assert.equal(notificationFor(row, 'signedOut', false, false), null)
  assert.equal(notificationFor(row, 'signedIn', false, true), null, 'on screen, the person can see it')
  const expiring: SignInRow = { ...site(), state: 'expiring', expires: NOW + 1000, slides: false }
  assert.equal(notificationFor(expiring, 'signedIn', false, false), 'expiring')
  assert.equal(notificationFor(expiring, 'signedIn', true, false), null, 'told once')
})

test('a stored file cannot carry a cookie value, and is rewritten without one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-signins-'))
  try {
    const file = join(dir, 'signins.json')
    writeFileSync(
      file,
      JSON.stringify({
        sites: [
          {
            site: 'example.com',
            url: 'https://example.com/',
            identity: ['me@example.com'],
            heldIn: 'cookies',
            auth: [{ name: 'sid', domain: '.example.com', path: '/', value: 'SECRET-TOKEN' }]
          }
        ],
        ignored: []
      }),
      'utf8'
    )
    const store = new SignInsStore(file)
    assert.equal(JSON.stringify(store.get()).includes('SECRET-TOKEN'), false, 'the value survived the read')
    store.update((current) => current)
    assert.equal(readFileSync(file, 'utf8').includes('SECRET-TOKEN'), false, 'the value survived the rewrite')
    assert.ok(existsSync(file))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('sanitising repairs a hand-edited row and drops unknown sites', () => {
  const file = sanitizeSignInFile({
    sites: [
      { site: 'https://www.example.com/x', identity: ['a', 3], heldIn: 'made-up', keepAlive: false },
      { site: 'not a domain' },
      { site: 'example.com', identity: ['second'] }
    ],
    ignored: ['bad host', 'example.org']
  })
  assert.equal(file.sites.length, 1, "the duplicate domain is one row")
  assert.deepEqual(file.sites[0]?.identity, ['a'])
  assert.equal(file.sites[0]?.heldIn, null)
  assert.equal(file.sites[0]?.keepAlive, false)
  assert.deepEqual(file.ignored, ['example.org'])
})

test('homeOf drops the query, where tokens live', () => {
  assert.equal(homeOf('https://example.com/article?token=secret#part'), 'https://example.com/article')
  assert.equal(homeOf('https://passport.example.com/login?next=x'), 'https://example.com/')
})
