/**
 * @kind regression
 *
 * The browser told two different stories about itself, and both were true at once.
 *
 *   sec-ch-ua header     "Chromium";v="156", "Google Chrome";v="156", "Not:A-Brand";v="99"
 *   navigator.brands      [{Not:A-Brand, 8}, {Chromium, 156}]            - no product brand
 *   getHighEntropyValues  fullVersionList without Google Chrome, uaFullVersion 156.0.8078.100
 *
 * Measured with scripts/probe-fingerprint.mjs against a live window, not read off the source. Two surfaces, one
 * fact, kept by hand in two places - the grease version disagreed (99 against 8) and the product brand was in
 * one and not the other. A fingerprint script does not need to know which one is right to decide the browser is
 * lying; it needs only the disagreement.
 *
 * These assertions are about agreement, not about values. Any future change is free to pick different numbers
 * as long as every surface reports the same ones.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  acceptLanguages,
  brandEntries,
  brandList,
  clientHintHeaders,
  IDENTITY_SCRIPT,
  identitySource,
  languageTags,
  presentsAsChrome,
  setReportedLanguages
} from '../src/main/browser-identity'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'

const parsed = (): { brand: string; version: string }[] =>
  (clientHintHeaders(UA)['sec-ch-ua'] ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => {
      const match = /^"([^"]+)";v="([^"]+)"$/.exec(entry)
      assert.ok(match, `sec-ch-ua has a member that is not brand;version: ${entry}`)
      return { brand: match[1] ?? '', version: match[2] ?? '' }
    })

test('the header and the page report the same brand list', () => {
  const engine = [
    { brand: 'Not:A-Brand', version: '8' },
    { brand: 'Chromium', version: '156' }
  ]
  assert.deepEqual(parsed(), brandList(UA, engine))
})

test('the header names the product brand, not only the engine', () => {
  // The original rejection, in one line: a browser claiming Chrome while announcing Chromium.
  assert.deepEqual(
    parsed().map((entry) => entry.brand),
    ['Not:A-Brand', 'Chromium', 'Google Chrome']
  )
})

test('a grease entry is reported once, and the engine keeps its own value', () => {
  const engine = [{ brand: 'Not:A-Brand', version: '8' }, { brand: 'Chromium', version: '156' }]
  const brands = brandList(UA, engine)
  assert.equal(brands.filter((entry) => /not.?a.?brand/i.test(entry.brand)).length, 1)
  assert.match(JSON.stringify(brands), /"version":"8"/)
})

test('the injected script takes over getHighEntropyValues, which is what a sign-in page asks', () => {
  // Behaviour, against a stand-in engine: an unpatched answer must come back with the product brand added and
  // the full version list agreeing with it.
  const engineBrands = [
    { brand: 'Not:A-Brand', version: '8' },
    { brand: 'Chromium', version: '156' }
  ]
  const proto = {
    get brands() {
      return engineBrands
    },
    getHighEntropyValues(hints: string[]) {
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
  Object.defineProperty(navigator, 'userAgentData', {
    get: () => Object.create(proto),
    configurable: true
  })
  Object.defineProperty(navigator, 'userAgent', { value: UA, configurable: true })

  new Function('window', 'navigator', IDENTITY_SCRIPT)({}, navigator) as unknown

  const instance = Object.create(proto) as {
    getHighEntropyValues: (hints: string[]) => Promise<{
      brands: { brand: string; version: string }[]
      uaFullVersion: string
      fullVersionList: { brand: string; version: string }[]
    }>
  }
  return instance.getHighEntropyValues(['fullVersionList', 'uaFullVersion']).then((values) => {
    assert.deepEqual(
      values.brands.map((entry) => entry.brand),
      ['Not:A-Brand', 'Chromium', 'Google Chrome']
    )
    assert.deepEqual(
      values.fullVersionList.map((entry) => entry.brand),
      ['Not:A-Brand', 'Chromium', 'Google Chrome']
    )
    // The full version is the engine's, not the reduced one in the UA: a four-part version that disagrees with
    // the engine is the same kind of tell as the missing brand.
    assert.equal(values.uaFullVersion, '156.0.8078.100')
    assert.match(JSON.stringify(values.fullVersionList), /Google Chrome","version":"156\.0\.8078\.100"/)
  })
})

test('the script runs twice without stacking a second wrapper', () => {
  const engineBrands = [{ brand: 'Not:A-Brand', version: '8' }, { brand: 'Chromium', version: '156' }]
  let calls = 0
  const proto = {
    get brands() {
      return engineBrands
    },
    getHighEntropyValues() {
      calls += 1
      return Promise.resolve({ brands: engineBrands, uaFullVersion: '156.0.8078.100', fullVersionList: [] })
    }
  }
  const navigator: Record<string, unknown> = {}
  Object.defineProperty(navigator, 'userAgentData', { get: () => Object.create(proto), configurable: true })
  Object.defineProperty(navigator, 'userAgent', { value: UA, configurable: true })

  new Function('window', 'navigator', IDENTITY_SCRIPT)({}, navigator)
  new Function('window', 'navigator', IDENTITY_SCRIPT)({}, navigator)

  const instance = Object.create(proto) as { getHighEntropyValues: () => Promise<unknown> }
  return instance.getHighEntropyValues().then(() => {
    assert.equal(calls, 1, 'the engine was called once, so the wrapper did not stack')
  })
})

test('brandEntries is the one place the list is built', () => {
  // If somebody adds a fourth surface, it can start here instead of inventing a fourth opinion.
  assert.deepEqual(brandEntries('156'), parsed())
})

test('navigator.languages says what Accept-Language says', () => {
  // The same defect as the brand list, one array further in. Measured on this machine before the fix:
  // navigator.languages was ["zh-CN","zh-Hans-CN"] while the header went out as "zh-CN,zh;q=0.9,en;q=0.8".
  // A real Chrome on a zh-CN Windows reports ["zh-CN","zh"] - so the third tag is not a Chrome tag at all.
  setReportedLanguages(languageTags('zh-CN'))

  // A stand-in Navigator whose prototype carries the engine's answer, as the real one does.
  const engine = ['zh-CN', 'zh-Hans-CN']
  const FakeNavigator: new () => object = function FakeNavigator(): void {} as unknown as new () => object
  Object.defineProperty(FakeNavigator.prototype, 'languages', { configurable: true, get: () => engine })
  Object.defineProperty(FakeNavigator.prototype, 'language', { configurable: true, get: () => engine[0] })

  const navigator = (new FakeNavigator()) as unknown as Record<string, unknown>
  Object.defineProperty(navigator, 'userAgentData', { get: () => undefined, configurable: true })
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
    configurable: true
  })

  new Function('window', 'navigator', 'Navigator', identitySource())({}, navigator, FakeNavigator)

  const instance = (new FakeNavigator()) as unknown as { languages: string[]; language: string }
  assert.deepEqual(instance.languages, ['zh-CN', 'zh', 'en'])
  assert.equal(instance.language, 'zh-CN')
  // And the header it has to agree with is built from the same list.
  assert.equal(acceptLanguages('zh-CN'), 'zh-CN,zh;q=0.9,en;q=0.8')
})
test('without a language list the script leaves navigator.languages alone', () => {
  // IDENTITY_SCRIPT is the script with no locale. Patching to an empty array would be worse than not patching:
  // a browser reporting no languages at all is its own tell.
  const engine = ['zh-CN', 'zh-Hans-CN']
  const FakeNavigator: new () => object = function FakeNavigator(): void {} as unknown as new () => object
  Object.defineProperty(FakeNavigator.prototype, 'languages', { configurable: true, get: () => engine })
  const navigator = (new FakeNavigator()) as unknown as Record<string, unknown>
  Object.defineProperty(navigator, 'userAgentData', { get: () => undefined, configurable: true })
  new Function('window', 'navigator', 'Navigator', IDENTITY_SCRIPT)({}, navigator, FakeNavigator)
  assert.deepEqual(((new FakeNavigator()) as unknown as { languages: string[] }).languages, ['zh-CN', 'zh-Hans-CN'])
})

test('an engine that already is Chrome is left alone', () => {
  // The switch that decides whether any of the laundering above runs. Both halves are asserted, because a
  // predicate that answers "native" to everything would turn the app's own identity work off silently.
  assert.equal(presentsAsChrome('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'), true)
  assert.equal(presentsAsChrome('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Aster/0.34.5 Chrome/156.0.8078.100 Electron/45.3.0 Safari/537.36'), false)
  assert.equal(presentsAsChrome(''), false, 'an unreadable UA is not a reason to skip the work')
})
