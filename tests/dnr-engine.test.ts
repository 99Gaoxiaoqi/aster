/**
 * @kind regression
 *
 * The declarativeNetRequest matcher: url patterns, RE2-only regexes, precedence, and the header
 * operations. These rules come from extensions, one of which will eventually be an ad blocker with
 * tens of thousands of them, so two properties matter beyond "it matches":
 *
 *   - matching stays linear in the URL (a pattern language cannot backtrack, a regex is RE2), and
 *   - a rule that is wrong is dropped or refused, never allowed to throw away the other rules.
 *
 * The precedence table is Chrome's, and the cases below are the ones where a plausible implementation
 * gets a different answer: allow above block at equal priority, priority above rank, third-party
 * scoping, and header changes below an allow being suppressed.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { RuleEngine, isSafeRegex, toResourceType } from '../src/main/extensions/dnr/engine'
import { applyHeaderOps } from '../src/main/extensions/dnr/manager'
import type { RequestInfo, Rule } from '../src/main/extensions/dnr/types'
import { UrlPattern, globMatches, linearRegExp } from '../src/main/extensions/dnr/url-pattern'

const request = (over: Partial<RequestInfo> = {}): RequestInfo => ({
  url: 'https://example.com/page',
  method: 'GET',
  type: 'script',
  tabId: 1,
  ...over
})

const rule = (over: Partial<Rule> & { condition?: Rule['condition'] } = {}): Rule => ({
  id: 1,
  priority: 1,
  condition: { urlFilter: 'ads', ...(over.condition ?? {}) },
  action: { type: 'block' },
  ...over
})

test('url patterns anchor at the start of the host, at a label, or at the URL’s start', () => {
  const domain = new UrlPattern('||ads.example^')
  assert.equal(domain.test('https://ads.example/banner.js'), true)
  assert.equal(domain.test('https://sub.ads.example/x'), true)
  assert.equal(domain.test('https://notads.example/x'), false)
  assert.equal(domain.test('https://example.com/?u=ads.example'), false, 'the host anchor is the host')

  const start = new UrlPattern('|https://')
  assert.equal(start.test('https://a.test/'), true)
  assert.equal(start.test('http://a.test/https://'), false)

  const end = new UrlPattern('-banner|')
  assert.equal(end.test('https://a.test/x-banner'), true)
  assert.equal(end.test('https://a.test/x-banner?y'), false)

  const wildcard = new UrlPattern('*/ads/*')
  assert.equal(wildcard.test('https://a.test/x/ads/y'), true)
  assert.equal(wildcard.test('https://a.test/x/adsy'), false)

  const caret = new UrlPattern('||example.com^')
  assert.equal(caret.test('https://example.com'), true, 'the URL’s end is a separator')
  assert.equal(caret.test('https://example.com.evil.test/'), false)
  assert.equal(caret.test('https://example.company/'), false)
})

test('a urlFilter is case-insensitive unless the rule says otherwise', () => {
  assert.equal(new UrlPattern('ADS').test('https://a.test/Ads.js'), true)
  assert.equal(new UrlPattern('ADS', true).test('https://a.test/Ads.js'), false)
})

test('glob matching (used for host-permission paths) is a pattern, not a regex', () => {
  assert.equal(globMatches('/*', '/anything/at/all'), true)
  assert.equal(globMatches('/a*', '/abc'), true)
  assert.equal(globMatches('/a*b', '/axxxb'), true)
  assert.equal(globMatches('/a*', '/abc/d'), true, 'a trailing * covers the rest, slashes included')
  assert.equal(globMatches('/b*', '/abc'), false, 'the prefix must still match')
  assert.equal(globMatches('/(a)+', '/(a)+'), true, 'parentheses are literal')
})

test('regex filters run on RE2: no backreferences, no lookarounds, a length limit', () => {
  assert.equal(isSafeRegex('^https://[a-z]+\\.test/.*'), true)
  assert.equal(isSafeRegex('(a)\\1'), false, 'a backreference')
  assert.equal(isSafeRegex('(?=ads)'), false, 'a lookaround')
  assert.equal(isSafeRegex('a'.repeat(2001)), false, 'over Chrome’s 2000-character limit')
  const compiled = linearRegExp('^https://ads\\.([a-z]+)/')
  if (compiled === null) throw new Error('expected a compiled regex')
  assert.equal(compiled.test('https://ads.example/x'), true)
  assert.deepEqual(compiled.exec('https://ads.example/x')?.[1], 'example')
})

test('a rule whose regex RE2 refuses is dropped, and its neighbours still work', () => {
  const engine = new RuleEngine()
  engine.setRules('ext', 'set', [
    rule({ id: 1, condition: { regexFilter: '(a)\\1' } }),
    rule({ id: 2, condition: { urlFilter: 'ads' } })
  ])
  assert.equal(engine.size, 1)
  assert.deepEqual(engine.match(request({ url: 'https://a.test/ads' })).cancel, true)
})

test('at equal priority allow beats block; higher priority wins over rank', () => {
  const engine = new RuleEngine()
  engine.setRules('ext', 'set', [
    rule({ id: 1, condition: { urlFilter: 'ads' }, action: { type: 'block' } }),
    rule({ id: 2, condition: { urlFilter: 'ads' }, action: { type: 'allow' } })
  ])
  const allowed = engine.match(request({ url: 'https://a.test/ads' }))
  assert.equal(allowed.cancel, undefined)
  assert.equal(allowed.allowed, true)

  const higher = new RuleEngine()
  // A redirect without host access is not applied (Chrome), which would leave the block standing.
  higher.setHostAccess('ext', () => true)
  higher.setRules('ext', 'set', [
    rule({ id: 1, condition: { urlFilter: 'ads' }, action: { type: 'block' } }),
    rule({ id: 2, priority: 5, condition: { urlFilter: 'ads' }, action: { type: 'redirect', redirect: { url: 'https://ok.test/' } } })
  ])
  const decision = higher.match(request({ url: 'https://a.test/ads' }))
  assert.equal(decision.cancel, undefined)
  assert.equal(decision.redirectUrl, 'https://ok.test/')
})

test('two extensions do not compete: a block from one stands even if the other allows', () => {
  const engine = new RuleEngine()
  engine.setRules('blocker', 'set', [rule({ condition: { urlFilter: 'ads' } })])
  engine.setRules('allower', 'set', [rule({ condition: { urlFilter: 'ads' }, action: { type: 'allow' } })])
  assert.equal(engine.match(request({ url: 'https://a.test/ads' })).cancel, true)
})

test('without resourceTypes a rule matches everything except the top document', () => {
  const engine = new RuleEngine()
  engine.setRules('ext', 'set', [rule({ condition: { urlFilter: 'ads' } })])
  assert.equal(engine.match(request({ url: 'https://a.test/ads', type: 'main_frame' })).cancel, undefined)
  assert.equal(engine.match(request({ url: 'https://a.test/ads', type: 'image' })).cancel, true)
  assert.equal(
    engine.match(request({ url: 'https://a.test/ads', type: 'image' })).cancel,
    true,
    'and a listed type still matches'
  )

  const scoped = new RuleEngine()
  scoped.setRules('ext', 'set', [rule({ condition: { urlFilter: 'ads', resourceTypes: ['main_frame'] } })])
  assert.equal(scoped.match(request({ url: 'https://a.test/ads', type: 'main_frame' })).cancel, true)
  assert.equal(scoped.match(request({ url: 'https://a.test/ads', type: 'script' })).cancel, undefined)
})

test('request domains, initiators and third-party scope decide who the rule applies to', () => {
  const engine = new RuleEngine()
  engine.setRules('ext', 'set', [
    rule({
      condition: {
        urlFilter: 'cdn',
        requestDomains: ['example.com'],
        initiatorDomains: ['news.test'],
        domainType: 'thirdParty'
      }
    })
  ])
  assert.equal(
    engine.match(request({ url: 'https://cdn.example.com/x', initiator: 'https://news.test/page' })).cancel,
    true
  )
  assert.equal(
    engine.match(request({ url: 'https://cdn.example.com/x', initiator: 'https://other.test/page' })).cancel,
    undefined,
    'a different initiator'
  )
  assert.equal(
    engine.match(request({ url: 'https://cdn.other.com/x', initiator: 'https://news.test/page' })).cancel,
    undefined,
    'a different request host'
  )
  assert.equal(
    engine.match(request({ url: 'https://cdn.example.com/x', initiator: 'https://example.com/page' })).cancel,
    undefined,
    'first-party, and the rule asked for third-party'
  )
})

test('a redirect can name a URL, an extension path, a regex group or a URL transform', () => {
  const engine = new RuleEngine()
  engine.setHostAccess('ext', () => true)
  engine.setRules('ext', 'set', [
    rule({ id: 1, condition: { urlFilter: 'one' }, action: { type: 'redirect', redirect: { url: 'https://ok.test/' } } }),
    rule({ id: 2, condition: { urlFilter: 'two' }, action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } } }),
    rule({
      id: 3,
      condition: { regexFilter: '^https://old\\.test/(.*)$' },
      action: { type: 'redirect', redirect: { regexSubstitution: 'https://new.test/\\1' } }
    }),
    rule({
      id: 4,
      condition: { urlFilter: 'four.test' },
      action: {
        type: 'redirect',
        redirect: {
          transform: {
            scheme: 'https',
            host: 'new.test',
            path: '/moved',
            queryTransform: { removeParams: ['utm_source'], addOrReplaceParams: [{ key: 'from', value: 'dnr' }] }
          }
        }
      }
    })
  ])
  assert.equal(engine.match(request({ url: 'https://a.test/one' })).redirectUrl, 'https://ok.test/')
  assert.equal(
    engine.match(request({ url: 'https://a.test/two' })).redirectUrl,
    'chrome-extension://ext/blocked.html'
  )
  assert.equal(
    engine.match(request({ url: 'https://old.test/a/b' })).redirectUrl,
    'https://new.test/a/b'
  )
  assert.equal(
    engine.match(request({ url: 'https://four.test/x?utm_source=x' })).redirectUrl,
    'https://new.test/moved?from=dnr'
  )
})

test('redirect and header rules need host access; block rules do not', () => {
  const engine = new RuleEngine()
  engine.setHostAccess('ext', (url) => url.includes('allowed.test'))
  engine.setRules('ext', 'set', [
    rule({ id: 1, condition: { urlFilter: 'redir' }, action: { type: 'redirect', redirect: { url: 'https://ok.test/' } } }),
    rule({ id: 2, condition: { urlFilter: 'block' }, action: { type: 'block' } })
  ])
  assert.equal(engine.match(request({ url: 'https://denied.test/redir' })).redirectUrl, undefined)
  assert.equal(engine.match(request({ url: 'https://allowed.test/redir' })).redirectUrl, 'https://ok.test/')
  assert.equal(engine.match(request({ url: 'https://denied.test/block' })).cancel, true)
})

test('upgradeScheme only rewrites http, and headers below a winning allow do not apply', () => {
  const engine = new RuleEngine()
  engine.setHostAccess('ext', () => true)
  engine.setRules('ext', 'set', [
    rule({ id: 1, condition: { urlFilter: 'up' }, action: { type: 'upgradeScheme' } }),
    rule({
      id: 2,
      priority: 2,
      condition: { urlFilter: 'hdr' },
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'X-Test', operation: 'set', value: 'yes' }] }
    }),
    rule({ id: 3, priority: 5, condition: { urlFilter: 'hdr' }, action: { type: 'allow' } })
  ])
  assert.equal(engine.match(request({ url: 'http://a.test/up' })).redirectUrl, 'https://a.test/up')
  assert.equal(engine.match(request({ url: 'https://a.test/up' })).redirectUrl, undefined)
  assert.deepEqual(engine.match(request({ url: 'https://a.test/hdr' })).requestHeaders, [])
})

test('header operations settle per name: set/remove beat append, last set wins', () => {
  const ops = [
    { header: 'X-A', operation: 'append' as const, value: 'one' },
    { header: 'X-A', operation: 'append' as const, value: 'two' },
    { header: 'x-b', operation: 'set' as const, value: 'first' },
    { header: 'X-B', operation: 'set' as const, value: 'second' },
    { header: 'X-C', operation: 'set' as const, value: 'gone' },
    { header: 'X-C', operation: 'remove' as const }
  ]
  const engine = new RuleEngine()
  engine.setHostAccess('ext', () => true)
  engine.setRules('ext', 'set', [
    rule({ id: 1, priority: 5, condition: { urlFilter: 'hdr' }, action: { type: 'modifyHeaders', requestHeaders: ops } })
  ])
  const applied = engine.match(request({ url: 'https://a.test/hdr' })).requestHeaders
  assert.deepEqual(applied, [
    { header: 'X-A', operation: 'append', value: 'one' },
    { header: 'X-A', operation: 'append', value: 'two' },
    { header: 'x-b', operation: 'set', value: 'first' },
    { header: 'X-C', operation: 'set', value: 'gone' }
  ])
})

test('applyHeaderOps edits a header record case-insensitively, as Electron hands it over', () => {
  const headers = { 'Content-Type': 'text/html', 'Set-Cookie': ['a=1', 'b=2'] }
  const next = applyHeaderOps(headers, [
    { header: 'content-type', operation: 'set', value: 'application/json' },
    { header: 'x-new', operation: 'append', value: 'one' },
    { header: 'X-New', operation: 'append', value: 'two' },
    { header: 'set-cookie', operation: 'remove' }
  ])
  assert.deepEqual(next['content-type'], ['application/json'])
  assert.deepEqual(next['x-new'], ['one, two'])
  assert.equal(next['set-cookie'], undefined)
})

test('Electron resource types map to the DNR vocabulary, with unknown kinds in "other"', () => {
  assert.equal(toResourceType('mainFrame'), 'main_frame')
  assert.equal(toResourceType('subFrame'), 'sub_frame')
  assert.equal(toResourceType('xhr'), 'xmlhttprequest')
  assert.equal(toResourceType('webSocket'), 'websocket')
  assert.equal(toResourceType('cspReport'), 'csp_report')
  assert.equal(toResourceType('somethingNew'), 'other')
})
