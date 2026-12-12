/**
 * The `aster://` route table, checked as a table.
 *
 * What this can see: which page a url is routed to, that the prefix row is last, and that an address
 * nobody owns falls through to the 404 page. What it cannot see: whether a page renders correctly -
 * that is the page modules' own tests, plus the byte-for-byte comparison recorded on the card (#102).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { ASTER_ROUTES, routeFor } from '../src/main/protocol/aster-router.js'

const routePath = (raw: string): string | null => {
  const route = routeFor(new URL(raw))
  return route === null ? null : route.path
}

test('every page the app links to has a row', () => {
  const urls: Array<[string, string]> = [
    ['aster://selection-card/card/1', '/selection-card'],
    ['aster://quick-look/close', '/quick-look'],
    ['aster://error?url=x', '/error'],
    ['aster://history', '/history'],
    ['aster://bookmarks?action=remove&url=x&confirm=yes', '/bookmarks'],
    ['aster://reader?id=3', '/reader'],
    ['aster://translate?text=x', '/translate'],
    ['aster://recall?q=x', '/recall'],
    ['aster://activity?view=week', '/activity'],
    ['aster://downloads', '/downloads'],
    ['aster://newtab', '/newtab'],
    ['aster://newtab/assets/index.js', '/assets']
  ]
  for (const [url, expected] of urls) {
    assert.equal(routePath(url), expected, `${url} must route to ${expected}`)
  }
})

test('the path spelling works too, because both forms appear in the app', () => {
  assert.equal(routePath('aster://some-page/error?url=x'), '/error')
  assert.equal(routePath('aster://some-page/history'), '/history')
})

test('an address nobody owns falls through instead of guessing', () => {
  assert.equal(routePath('aster://not-a-page'), null)
  assert.equal(routePath('aster://'), null)
  // A known host owns every path under it - that is what the old `hostname === 'history'` test did,
  // so `aster://history/anything` is the history page, not a 404.
  assert.equal(routePath('aster://history/nope'), '/history')
})

test('the prefix row is last, so it cannot swallow exact matches', () => {
  const prefixes = ASTER_ROUTES.map((route, index) => (route.prefix === true ? index : -1)).filter((index) => index >= 0)
  assert.equal(prefixes.length, 1, 'exactly one prefix row')
  const newtabAt = ASTER_ROUTES.findIndex((route) => route.path === '/newtab')
  assert.equal(prefixes[0], newtabAt - 1, 'the prefix row sits directly before /newtab, as the old branch did')
})

test('every row is a path plus a function - no conditions inside the table', () => {
  for (const route of ASTER_ROUTES) {
    assert.match(route.path, /^\/[a-z-]+$/, `row path ${route.path} must be a plain path`)
    assert.equal(typeof route.handle, 'function', `${route.path} has no handler`)
  }
})
