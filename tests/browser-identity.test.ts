/**
 * @kind regression
 *
 * The identity is only worth anything if its parts agree, so the assertions here are about the set and
 * not about any one value being present. The failure this guards is silent: a Chrome-shaped UA whose
 * `chrome` object has no `app` is read as an embedded browser and answered with a sign-in loop, which
 * looks like a network problem and not like a string that was never injected.
 *
 * The fixtures carry the tokens that must disappear (`Electron/`, `Aster/`), and that is asserted rather
 * than assumed: with an already-clean fixture the "strips Electron" test would pass against a function
 * that does nothing at all.
 *
 * Not covered: whether a real site accepts the result. That needs a window, a session and a Google login,
 * and only an owner at the keyboard can answer it.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  IDENTITY_SCRIPT,
  acceptLanguages,
  chromeUserAgent,
  describeIdentity,
  languageTags,
  type CurrentIdentity
} from '../src/main/browser-identity.js'

/** What Electron reports for Aster: app name, Electron, and the full four-part Chrome version. */
const ELECTRON_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Aster/0.25.0 Chrome/142.0.7444.59 Electron/45.3.2 Safari/537.36'

/** What stock Chrome reports on the same machine: no app, no Electron, a reduced Chrome version. */
const STOCK_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

const appOf = (window: Record<string, unknown>): Record<string, unknown> =>
  (window.chrome as Record<string, unknown>).app as Record<string, unknown>

/** Run the injected source against a stand-in `window`, as the page's main world would. */
const inject = (window: Record<string, unknown>): Record<string, unknown> => {
  const run = new Function('window', IDENTITY_SCRIPT) as (target: Record<string, unknown>) => void
  run(window)
  return window
}

test('the app token and Electron are gone, and the real chrome version survives', () => {
  // Premise, asserted: a fixture without these tokens would let a no-op pass the test below.
  assert.match(ELECTRON_UA, /Electron\/\d/)
  assert.match(ELECTRON_UA, /Aster\/\d/)

  const reduced = chromeUserAgent(ELECTRON_UA)
  assert.equal(reduced, STOCK_UA)
  assert.doesNotMatch(reduced, /Electron/i)
  assert.doesNotMatch(reduced, /Aster/)
  // Not "a" version: the version Electron was built on, so the UA and the Client Hints Chromium reports
  // cannot disagree.
  assert.match(reduced, /Chrome\/142\.0\.0\.0 /)
})

test('the platform token is kept, because it is the one part of Electron\'s UA that is true', () => {
  const mac = chromeUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Aster/0.25.0 Chrome/142.0.7444.59 Electron/45.3.2 Safari/537.36'
  )
  assert.equal(
    mac,
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
  )

  const linux = chromeUserAgent(
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Aster/0.25.0 Chrome/142.0.7444.59 Electron/45.3.2 Safari/537.36'
  )
  assert.match(linux, /^Mozilla\/5\.0 \(X11; Linux x86_64\) /)
})

test('a UA that already looks like stock chrome is returned untouched, not rebuilt', () => {
  // Identity matters to the caller: it decides "already applied" by comparing before and after.
  assert.equal(chromeUserAgent(STOCK_UA), STOCK_UA)
})

test('a UA that cannot be read is left alone rather than given an invented version', () => {
  const unreadable = [
    '',
    'Aster/0.25.0 Electron/45.3.2',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/latest Safari/537.36',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.59 Safari/537.36'
  ]
  for (const input of unreadable) {
    assert.equal(chromeUserAgent(input), input, `rewritten: ${JSON.stringify(input)}`)
  }
  // The specific lie this refuses: a plausible version for a string nobody understood.
  assert.doesNotMatch(chromeUserAgent('Aster/0.25.0 Electron/45.3.2'), /Chrome\/\d/)
})

test('reducing twice is reducing once', () => {
  const once = chromeUserAgent(ELECTRON_UA)
  assert.equal(chromeUserAgent(once), once)
})

test('accept-language is chrome\'s list for the locale, not the one tag a request could carry', () => {
  assert.equal(acceptLanguages('zh-CN'), 'zh-CN,zh;q=0.9,en;q=0.8')
  assert.equal(acceptLanguages('en-US'), 'en-US,en;q=0.9')
  // The same locale written the way a Windows locale name is, and a whole header handed back to us.
  assert.equal(acceptLanguages('zh_cn'), 'zh-CN,zh;q=0.9,en;q=0.8')
  assert.equal(acceptLanguages('zh-CN,zh;q=0.9'), 'zh-CN,zh;q=0.9,en;q=0.8')
})

test('an unreadable locale falls back to what a fresh profile reports, not to an empty header', () => {
  for (const locale of ['', '   ', '??', 'not a locale']) {
    assert.equal(acceptLanguages(locale), 'en-US,en;q=0.9', `accepted: ${JSON.stringify(locale)}`)
  }
})

test('the header and the tag list are the same order, so navigator.languages can repeat it', () => {
  const header = acceptLanguages('zh-Hans-CN')
  const tags = languageTags('zh-Hans-CN')
  assert.deepEqual(tags, ['zh-Hans-CN', 'zh', 'en'])
  assert.deepEqual(
    header.split(',').map((entry) => entry.split(';')[0] ?? ''),
    tags
  )

  // q-values step down and never repeat: a site reading only the weights must see one preference order.
  const weights = header
    .split(',')
    .slice(1)
    .map((entry) => Number(entry.split(';q=')[1] ?? '1'))
  assert.deepEqual(weights, [0.9, 0.8])
  assert.doesNotMatch(header.split(',')[0] ?? '', /;q=/)
})

test('the injected script compiles, which is all a string can be checked for on its own', () => {
  assert.doesNotThrow(() => new Function(IDENTITY_SCRIPT))
})

test('the script adds chrome.app with chromium\'s members when the page has none', () => {
  const window = inject({})
  const app = appOf(window)
  assert.ok(app, 'chrome.app must exist after injection')

  const installState = app.InstallState as Record<string, string>
  assert.equal(installState.NOT_INSTALLED, 'not_installed')
  assert.equal(installState.INSTALLED, 'installed')
  assert.equal(installState.DISABLED, 'disabled')

  const runningState = app.RunningState as Record<string, string>
  assert.equal(runningState.CANNOT_RUN, 'cannot_run')

  assert.equal((app.getIsInstalled as () => boolean)(), false)
  assert.equal((app.getDetails as () => unknown)(), null)
  assert.equal((app.runningState as () => string)(), 'cannot_run')

  const installStateCallback = app.installState as (callback: (state: string) => void) => void
  let reported = ''
  installStateCallback((state) => {
    reported = state
  })
  assert.equal(reported, 'not_installed')
})

test('the script never replaces a chrome.app the page or an extension already has', () => {
  const mine = { isInstalled: true }
  const window = inject({ chrome: { app: mine } })
  assert.equal(appOf(window), mine)

  // Running it again is the same as running it once: no second object, no lost members.
  inject(window)
  assert.equal(appOf(window), mine)
})

test('other chrome members are kept, and a chrome that is not an object is replaced', () => {
  const csi = (): string => 'csi'
  const withCsi = inject({ chrome: { csi } })
  assert.equal((withCsi.chrome as Record<string, unknown>).csi, csi)
  assert.ok(appOf(withCsi))

  const broken = inject({ chrome: null })
  assert.ok(appOf(broken))
})

test('the plan names every piece that is wrong, so a refused login can be traced to one of them', () => {
  const session: CurrentIdentity = {
    userAgent: ELECTRON_UA,
    acceptLanguage: 'en-US,en;q=0.9',
    hasChromeApp: false,
    locale: 'zh-CN'
  }
  const plan = describeIdentity(session)
  assert.deepEqual(plan.changes, ['userAgent', 'acceptLanguage', 'chromeApp'])
  assert.equal(plan.complete, false)
  assert.equal(plan.injectScript, true)
  assert.equal(plan.userAgent, STOCK_UA)
  assert.equal(plan.acceptLanguage, 'zh-CN,zh;q=0.9,en;q=0.8')
})

test('a session that already agrees with itself has nothing to change', () => {
  const plan = describeIdentity({
    userAgent: STOCK_UA,
    acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
    hasChromeApp: true,
    locale: 'zh-CN'
  })
  assert.deepEqual(plan.changes, [])
  assert.equal(plan.complete, true)
  assert.equal(plan.injectScript, false)
})

test('one piece missing is reported as one piece, not as "the identity is wrong"', () => {
  const base: CurrentIdentity = {
    userAgent: STOCK_UA,
    acceptLanguage: 'en-US,en;q=0.9',
    hasChromeApp: true,
    locale: 'en-US'
  }
  assert.deepEqual(describeIdentity({ ...base, hasChromeApp: false }).changes, ['chromeApp'])
  assert.deepEqual(describeIdentity({ ...base, locale: 'zh-CN' }).changes, ['acceptLanguage'])
  assert.deepEqual(describeIdentity({ ...base, acceptLanguage: '' }).changes, ['acceptLanguage'])
})
