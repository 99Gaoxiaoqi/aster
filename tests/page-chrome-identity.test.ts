/**
 * @kind regression
 *
 * The page-side identity now runs from the frame preload. These tests execute the serialized function
 * against a stand-in main world: it must never invent `window.chrome` on a page that has none, must keep
 * existing members, and must provide Chrome's `csi` / `loadTimes` shapes beside `app` and the brands.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { installChromeIdentityInPage } from '../src/preload/page-chrome-identity.js'

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'

interface FakeNavigator extends Record<string, unknown> {
  languages?: readonly string[]
  language?: string
}

interface PageHarness {
  window: { chrome?: unknown }
  navigator: FakeNavigator
  paintTime: () => unknown
  run: (options?: { languages?: readonly string[] }) => void
}

const makeNavigatorClass = (initial: readonly string[]): new () => FakeNavigator => {
  const Fake = function FakeNavigator(): void {} as unknown as new () => FakeNavigator
  Object.defineProperty(Fake.prototype, 'languages', { configurable: true, get: () => initial })
  Object.defineProperty(Fake.prototype, 'language', { configurable: true, get: () => initial[0] })
  return Fake
}

const makeHarness = (input: {
  chrome?: unknown
  protocol?: string
  navigator?: Record<string, unknown>
  navigatorClass?: new () => FakeNavigator
  navigation?: Array<Record<string, unknown>>
  paints?: Array<Record<string, unknown>>
} = {}): PageHarness => {
  const nav = input.navigator ?? ({ languages: ['zh-CN', 'zh-Hans-CN'], language: 'zh-CN' } as FakeNavigator)
  const window: { chrome?: unknown } = {}
  if ('chrome' in input) window.chrome = input.chrome
  const context: Record<string, unknown> = {
    window,
    location: { protocol: input.protocol ?? 'https:' },
    navigator: nav,
    Navigator: input.navigatorClass,
    performance: {
      timeOrigin: 1_700_000_000_000,
      now: () => 42.5,
      getEntriesByType: (kind: string) =>
        kind === 'navigation' ? input.navigation ?? [] : kind === 'paint' ? input.paints ?? [] : []
    },
    setTimeout: (fn: () => void) => {
      fn()
      return 1
    }
  }
  vm.createContext(context)
  const run = (options: { languages?: readonly string[] } = {}): void => {
    vm.runInContext(`(${installChromeIdentityInPage.toString()})(${JSON.stringify(options)})`, context)
  }
  return { window, navigator: nav as FakeNavigator, paintTime: () => undefined, run }
}

test('a page without window.chrome stays without one', () => {
  const page = makeHarness()
  page.run({ languages: ['zh-CN'] })
  assert.equal('chrome' in page.window, false)
})

test('non-http documents are left alone, including extension and internal pages', () => {
  for (const protocol of ['aster:', 'chrome-extension:', 'file:', 'data:']) {
    const page = makeHarness({ chrome: {}, protocol })
    page.run({ languages: ['zh-CN'] })
    assert.deepEqual(Object.keys(page.window.chrome as object), [], `touched ${protocol}`)
  }
})

test('chrome.app gets Chromium members and does not overwrite an existing app', () => {
  const page = makeHarness({ chrome: {} })
  page.run()
  const app = (page.window.chrome as Record<string, unknown>).app as Record<string, unknown>
  assert.ok(app)
  const install = app.InstallState as Record<string, string>
  assert.equal(install.NOT_INSTALLED, 'not_installed')
  assert.equal(install.INSTALLED, 'installed')
  assert.equal(install.DISABLED, 'disabled')
  assert.equal((app.RunningState as Record<string, string>).CANNOT_RUN, 'cannot_run')
  assert.equal((app.getIsInstalled as () => boolean)(), false)
  assert.equal((app.getDetails as () => unknown)(), null)
  assert.equal((app.runningState as () => string)(), 'cannot_run')
  let reported = ''
  ;(app.installState as (callback: (state: string) => void) => void)((state) => {
    reported = state
  })
  assert.equal(reported, 'not_installed')

  const mine = { isInstalled: true }
  const second = makeHarness({ chrome: { app: mine, csi: () => 'mine' } })
  second.run()
  const target = second.window.chrome as Record<string, unknown>
  assert.equal(target.app, mine)
  assert.equal((target.csi as () => string)(), 'mine')
})

test('csi and loadTimes match the Chrome timing shapes from the page performance entries', () => {
  const page = makeHarness({
    chrome: {},
    navigation: [
      {
        nextHopProtocol: 'h2',
        type: 'navigate',
        startTime: 10,
        requestStart: 20,
        responseStart: 30,
        domContentLoadedEventEnd: 4000,
        loadEventEnd: 5000
      }
    ],
    paints: [{ name: 'first-paint', startTime: 1500 }]
  })
  page.run()
  const chrome = page.window.chrome as Record<string, unknown>
  const csi = (chrome.csi as () => Record<string, unknown>)()
  assert.deepEqual(plain(csi), {
    startE: 1_700_000_000_000,
    onloadT: 1_700_000_004_000,
    pageT: 42.5,
    tran: 15
  })
  const loadTimes = (chrome.loadTimes as () => Record<string, unknown>)()
  assert.deepEqual(plain(loadTimes), {
    requestTime: 1_700_000_000.02,
    startLoadTime: 1_700_000_000.01,
    commitLoadTime: 1_700_000_000.03,
    finishDocumentLoadTime: 1_700_000_004,
    finishLoadTime: 1_700_000_005,
    firstPaintTime: 1_700_000_001.5,
    firstPaintAfterLoadTime: 0,
    navigationType: 'Other',
    wasFetchedViaSpdy: true,
    wasNpnNegotiated: true,
    npnNegotiatedProtocol: 'h2',
    wasAlternateProtocolAvailable: false,
    connectionInfo: 'h2'
  })

  const back = makeHarness({
    chrome: {},
    navigation: [{ nextHopProtocol: 'http/1.1', type: 'back_forward', startTime: 0, requestStart: 0, responseStart: 0 }]
  })
  back.run()
  const second = (back.window.chrome as Record<string, unknown>).loadTimes as () => Record<string, unknown>
  assert.equal(second().navigationType, 'BackForward')
  assert.equal(second().wasFetchedViaSpdy, false)
  assert.equal(second().npnNegotiatedProtocol, 'unknown')
  assert.equal(second().connectionInfo, 'http/1.1')
})

test('brands patch lands on the prototype, keeps engine grease and does not stack', () => {
  let engineBrands = [
    { brand: 'Not:A-Brand', version: '8' },
    { brand: 'Chromium', version: '156' }
  ]
  const proto = {
    get brands() {
      return engineBrands
    }
  }
  const navigator: Record<string, unknown> = {}
  Object.defineProperty(navigator, 'userAgentData', { get: () => Object.create(proto), configurable: true })
  Object.defineProperty(navigator, 'userAgent', { value: UA, configurable: true })
  const page = makeHarness({ chrome: {}, navigator })
  page.run()
  const first = (Object.create(proto) as { brands: { brand: string }[] }).brands.map((entry) => entry.brand)
  assert.deepEqual(plain(first), ['Not:A-Brand', 'Chromium', 'Google Chrome'])
  const secondRead = (Object.create(proto) as { brands: { brand: string }[] }).brands.map((entry) => entry.brand)
  assert.deepEqual(plain(secondRead), plain(first))
  page.run()
  const thirdRead = (Object.create(proto) as { brands: { brand: string }[] }).brands.map((entry) => entry.brand)
  assert.deepEqual(plain(thirdRead), plain(first))
  const already = [{ brand: 'Google Chrome', version: '156' }]
  engineBrands = already
  assert.deepEqual(plain((Object.create(proto) as { brands: unknown[] }).brands), already)
})

test('navigator.languages follows the frame preload options, and empty options leave it alone', () => {
  const Fake = makeNavigatorClass(['zh-CN', 'zh-Hans-CN'])
  const nav = new Fake()
  Object.defineProperty(nav, 'userAgentData', { get: () => undefined, configurable: true })
  Object.defineProperty(nav, 'userAgent', { value: UA, configurable: true })
  const page = makeHarness({ chrome: {}, navigator: nav as Record<string, unknown>, navigatorClass: Fake })
  page.run({ languages: ['zh-CN', 'zh', 'en'] })
  assert.deepEqual(plain((new Fake() as FakeNavigator).languages), ['zh-CN', 'zh', 'en'])
  assert.equal((new Fake() as FakeNavigator).language, 'zh-CN')

  const untouchedClass = makeNavigatorClass(['zh-CN', 'zh-Hans-CN'])
  const untouchedNav = new untouchedClass()
  const untouched = makeHarness({
    chrome: {},
    navigator: untouchedNav as Record<string, unknown>,
    navigatorClass: untouchedClass
  })
  untouched.run()
  assert.deepEqual(plain((new untouchedClass() as FakeNavigator).languages), ['zh-CN', 'zh-Hans-CN'])
})

test('getHighEntropyValues gains the product brand and keeps the engine full version', async () => {
  const engineBrands = [
    { brand: 'Not:A-Brand', version: '8' },
    { brand: 'Chromium', version: '156' }
  ]
  let calls = 0
  const proto = {
    get brands() {
      return engineBrands
    },
    getHighEntropyValues(hints: string[]) {
      calls += 1
      assert.deepEqual(hints, ['fullVersionList', 'uaFullVersion'])
      return Promise.resolve({
        brands: engineBrands,
        uaFullVersion: '156.0.8078.100',
        fullVersionList: [
          { brand: 'Not:A-Brand', version: '8.0.0.0' },
          { brand: 'Chromium', version: '156.0.8078.100' }
        ]
      })
    }
  }
  const navigator: Record<string, unknown> = {}
  Object.defineProperty(navigator, 'userAgentData', { get: () => Object.create(proto), configurable: true })
  Object.defineProperty(navigator, 'userAgent', { value: UA, configurable: true })
  const page = makeHarness({ chrome: {}, navigator })
  page.run()
  page.run()
  const instance = Object.create(proto) as { getHighEntropyValues: (hints: string[]) => Promise<Record<string, unknown>> }
  const values = await instance.getHighEntropyValues(['fullVersionList', 'uaFullVersion'])
  assert.equal(calls, 1)
  assert.equal(values['uaFullVersion'], '156.0.8078.100')
  const brands = values['brands'] as Array<{ brand: string }>
  assert.deepEqual(plain(brands.map((entry) => entry.brand)), ['Not:A-Brand', 'Chromium', 'Google Chrome'])
  const full = values['fullVersionList'] as Array<{ brand: string; version: string }>
  assert.deepEqual(plain(full.map((entry) => entry.brand)), ['Not:A-Brand', 'Chromium', 'Google Chrome'])
  assert.match(JSON.stringify(full), /Google Chrome","version":"156\.0\.8078\.100"/)
})
