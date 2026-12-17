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
  presentsAsChrome,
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

test('brandEntries is the one place the list is built', () => {
  // If somebody adds a fourth surface, it can start here instead of inventing a fourth opinion.
  assert.deepEqual(brandEntries('156'), parsed())
})

test('an engine that already is Chrome is left alone', () => {
  // The switch that decides whether any of the laundering above runs. Both halves are asserted, because a
  // predicate that answers "native" to everything would turn the app's own identity work off silently.
  assert.equal(presentsAsChrome('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'), true)
  assert.equal(presentsAsChrome('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Aster/0.34.5 Chrome/156.0.8078.100 Electron/45.3.0 Safari/537.36'), false)
  assert.equal(presentsAsChrome(''), false, 'an unreadable UA is not a reason to skip the work')
})
