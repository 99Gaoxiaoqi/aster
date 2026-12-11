/**
 * @kind behavior
 *
 * The card's site is the person's only basis for saying yes. The bug this pins is not cosmetic: the
 * active tab was 127.0.0.1, the action URL was example.com, and the card named 127.0.0.1 while issuing
 * a token for that tab. The tests below make the choice depend on the URL's site, and make "no matching
 * tab" produce no tab at all rather than borrowing the active one.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { chooseConfirmTab, placeConfirmCard } from '../src/main/confirm-tab.js'
import { siteOfUrl } from '../src/main/page-translate-model.js'

const active = { id: 3, url: 'http://127.0.0.1:8799/plain' }
const checkout = { id: 7, url: 'https://example.com/checkout' }
const reachable = [active, checkout]

test('a URL on another site replaces the active-tab candidate', () => {
  const chosen = chooseConfirmTab(active, reachable, checkout.url)

  assert.equal(chosen, checkout)
  assert.equal(siteOfUrl(chosen?.url ?? ''), siteOfUrl(checkout.url))
  assert.notEqual(chosen, active, 'the active tab must not be bound when the action names another site')
})

test('a URL on the candidate tab’s site keeps that tab, even on another path', () => {
  const chosen = chooseConfirmTab(checkout, reachable, 'https://example.com/account')

  assert.equal(chosen, checkout)
})

test('a URL-only card may find its own tab', () => {
  const chosen = chooseConfirmTab(null, reachable, checkout.url)

  assert.equal(chosen, checkout)
})

test('no tab on the URL’s site becomes no tab, not the active one', () => {
  const chosen = chooseConfirmTab(active, [active], 'https://elsewhere.test/pay')

  assert.equal(chosen, null)
  assert.notEqual(chosen, active)
})

test('a missing URL keeps the ordinary candidate resolution', () => {
  assert.equal(chooseConfirmTab(active, reachable, undefined), active)
  assert.equal(chooseConfirmTab(active, reachable, ''), active)
})

test('the card names the bound tab\'s site, never the URL site when no tab is bound', () => {
  const chosen = chooseConfirmTab(active, reachable, checkout.url)
  assert.deepEqual(placeConfirmCard(chosen, checkout.url), {
    targetUrl: checkout.url,
    site: 'example.com'
  })
  assert.deepEqual(placeConfirmCard(checkout, 'https://example.com/account'), {
    targetUrl: 'https://example.com/account',
    site: 'example.com'
  })

  assert.deepEqual(placeConfirmCard(null, checkout.url), {
    targetUrl: checkout.url,
    site: ''
  })
})
