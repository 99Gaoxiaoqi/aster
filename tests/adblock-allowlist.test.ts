/**
 * @kind regression
 *
 * Site exceptions by host, not by string. Every case here is one a settings screen produces by
 * accident: a pasted URL, a hand-typed wildcard, one site twice in two spellings, a bare word that is
 * nearly a domain.
 *
 * The list is an allowlist, not a list of "exceptions": in filter-rule vocabulary an exception is an
 * `@@` rule, and one word for two things is how a hostname ends up pasted into the rule box.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ALLOWLIST_LIMIT,
  blockCountLabel,
  isSiteAllowed,
  normalizeSite,
  setSiteAllowed,
} from '../src/renderer/src/adblock-allowlist.js'

test('a pasted URL becomes the host it points at', () => {
  assert.equal(normalizeSite('https://example.com/path?q=1#top'), 'example.com')
  assert.equal(normalizeSite('http://user:pw@example.com:8080/x'), 'example.com')
  assert.equal(normalizeSite('  EXAMPLE.com  '), 'example.com')
})

test('www and a leading wildcard collapse to the domain, so one site is one entry', () => {
  assert.equal(normalizeSite('www.example.com'), 'example.com')
  assert.equal(normalizeSite('*.example.com'), 'example.com')
})

test('things that are not web hosts are refused rather than stored as dead rules', () => {
  for (const input of ['', '   ', 'example', 'aster://history', 'file:///C:/x', 'exa mple.com', '.example.com', 'example..com']) {
    assert.equal(normalizeSite(input), null, 'accepted: ' + JSON.stringify(input))
  }
})

test('allow and disallow are one function, and it reports whether anything changed', () => {
  const added = setSiteAllowed([], 'example.com', true)
  assert.equal(added.changed, true)
  assert.deepEqual(added.list, ['example.com'])

  // Same site in a different spelling: no change, and it must not silently add a second entry.
  const again = setSiteAllowed(added.list, 'https://www.example.com/', true)
  assert.equal(again.changed, false)
  assert.deepEqual(again.list, ['example.com'])

  const removed = setSiteAllowed(added.list, 'https://www.example.com/', false)
  assert.equal(removed.changed, true)
  assert.deepEqual(removed.list, [])

  // Disallowing something that is not there is not an error, just nothing to do.
  assert.equal(setSiteAllowed([], 'example.com', false).changed, false)
})

test('a refused site says why, instead of appearing to be accepted', () => {
  const invalid = setSiteAllowed([], 'not a site', true)
  assert.equal(invalid.changed, false)
  assert.equal(invalid.reason, 'invalid')
})

test('the list has a ceiling, and reaching it is a refusal rather than a silent drop', () => {
  const full = Array.from({ length: ALLOWLIST_LIMIT }, (_, index) => 'site' + index + '.example')
  const result = setSiteAllowed(full, 'another.example', true)
  assert.equal(result.changed, false)
  assert.equal(result.reason, 'full')
  assert.equal(result.list.length, ALLOWLIST_LIMIT)
})

test('a page is allowed by its own host or a parent domain, never by a lookalike suffix', () => {
  const allowlist = ['example.com']
  assert.equal(isSiteAllowed(allowlist, 'https://example.com/x'), true)
  assert.equal(isSiteAllowed(allowlist, 'https://a.b.example.com/x'), true)
  // Without the dot boundary, `notexample.com` would be allowed by `example.com`.
  assert.equal(isSiteAllowed(allowlist, 'https://notexample.com/x'), false)
  assert.equal(isSiteAllowed(allowlist, 'https://example.org/x'), false)
})

// A stub translator: it returns the key, with params appended, so an assertion can name the key rather than
// depend on the wording. The real translations live in messages.ts and are checked by the catalog gate.
const t = (key: string, params?: Record<string, string | number>): string =>
  params === undefined ? key : key + ' ' + Object.values(params).join(' ')

test('the screen never prints a count the engine cannot back', () => {
  // With no network-layer hook, `0` next to an enabled switch reads as "on and blocking nothing",
  // which is a different claim from "not measured".
  const unwired = blockCountLabel(true, 'unwired', 0, t)
  assert.equal(unwired, 'adblock.unwired', 'the unwired state names itself instead of printing a count')

  assert.equal(blockCountLabel(false, 'wired', 12, t), 'adblock.off')
  assert.equal(blockCountLabel(true, 'wired', 12, t), 'adblock.blocked 12', 'a measured count is passed through')
})
