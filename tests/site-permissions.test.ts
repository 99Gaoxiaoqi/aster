/**
 * @kind detection
 *
 * Site permissions, as policy rather than as dialogs.
 *
 * Before this module existed there was no request handler at all, so a page could ask for the
 * microphone and the only thing standing in the way was Electron's default. The rules worth testing are
 * the ones that decide that answer, and every one of them fails towards "no":
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SITE_PERMISSION_COPY,
  SITE_PERMISSIONS,
  alwaysOpenedScheme,
  decisionFor,
  decisionText,
  externalScheme,
  mapPermission,
  neverOpenedScheme,
  originOf,
  requestText,
  sanitizeDecisions,
  withDecision,
  type SitePermissionDecision
} from '../src/shared/site-permissions.js'

test('an origin is the scheme, host and port - never the path', () => {
  assert.equal(originOf('https://example.test/a/b?c=1'), 'https://example.test')
  assert.equal(originOf('https://example.test:8443/x'), 'https://example.test:8443')
  // A decision about a page this app serves is a decision about this app, not about a website.
  assert.equal(originOf('aster://newtab'), null)
  assert.equal(originOf('file:///c:/x.html'), null)
  assert.equal(originOf('not a url'), null)
  assert.equal(originOf(''), null)
})

test('only the kinds we can explain are asked about', () => {
  for (const kind of SITE_PERMISSIONS) {
    const copy = SITE_PERMISSION_COPY[kind]
    assert.ok(copy.title.length > 0, `${kind} has no title`)
    assert.ok(copy.cost.length > 6, `${kind} does not say what saying yes means`)
  }
  // Electron knows more kinds than these; the rest are refused rather than waved through.
  assert.equal(mapPermission('media'), 'media')
  for (const kind of ['midiSysex', 'idle-detection', 'window-management', 'display-capture', 'openExternal']) {
    assert.equal(mapPermission(kind), kind, `${kind} is missing from the askable kinds`)
  }
  // Device kinds go through the chooser (device-chooser.ts), not a generic site-permission dialog.
  assert.equal(mapPermission('usb'), null)
  assert.equal(mapPermission('serial'), null)
  assert.equal(mapPermission('hid'), null)
  assert.equal(mapPermission('unknown-thing'), null)
})

test('no decision means no - the default is a refusal, not an ask', () => {
  assert.equal(decisionFor([], 'https://a.test', 'media'), null)
})

test('a decision is per origin and per kind', () => {
  const decisions: SitePermissionDecision[] = [
    { origin: 'https://a.test', permission: 'media', allowed: true, updatedAt: 1 }
  ]
  assert.equal(decisionFor(decisions, 'https://a.test', 'media'), true)
  assert.equal(decisionFor(decisions, 'https://a.test', 'geolocation'), null, 'a grant leaked to another kind')
  assert.equal(decisionFor(decisions, 'https://b.test', 'media'), null, 'a grant leaked to another origin')
})

test('setting a decision replaces the old one instead of adding a second', () => {
  const first: SitePermissionDecision[] = [{ origin: 'https://a.test', permission: 'media', allowed: true, updatedAt: 1 }]
  const next = withDecision(first, { origin: 'https://a.test', permission: 'media', allowed: false, updatedAt: 2 })
  assert.equal(next.length, 1)
  assert.equal(decisionFor(next, 'https://a.test', 'media'), false)
  assert.equal(first.length, 1, 'the input array was mutated')
})

test('a hand-edited file loses the bad entries, not the good ones', () => {
  const parsed = sanitizeDecisions({
    decisions: [
      { origin: 'https://a.test', permission: 'media', allowed: true, updatedAt: 3 },
      { origin: 'https://a.test', permission: 'usb', allowed: true },
      { origin: '', permission: 'media', allowed: true },
      { origin: 'https://b.test', permission: 'geolocation', allowed: 'yes' },
      null,
      'nonsense',
      { origin: 'https://c.test', permission: 'notifications', allowed: false }
    ]
  })
  assert.deepEqual(
    parsed.map((decision) => `${decision.origin}/${decision.permission}/${String(decision.allowed)}`),
    ['https://a.test/media/true', 'https://c.test/notifications/false']
  )
  assert.deepEqual(sanitizeDecisions(null), [])
  assert.deepEqual(sanitizeDecisions({ decisions: 'nope' }), [])
})

test('the question names the origin and what yes means', () => {
  const text = requestText('https://a.test', 'media')
  assert.match(text, /https:\/\/a\.test/)
  assert.match(text, /摄像头/)
  assert.match(text, /听到/)
  const denied = decisionText({ origin: 'https://a.test', permission: 'media', allowed: false, updatedAt: 0 })
  assert.match(denied, /拒绝/)
})

test('external protocol opens refuse dangerous schemes and pass mail links', () => {
  assert.equal(externalScheme('https://a.test/x'), 'https')
  assert.equal(externalScheme('ms-settings:defaultapps'), 'ms-settings')
  assert.equal(externalScheme('msteams://teams.microsoft.com/l/chat'), 'msteams')
  assert.equal(externalScheme('not a url'), null)
  assert.equal(neverOpenedScheme('javascript'), true)
  assert.equal(neverOpenedScheme('file'), true)
  assert.equal(neverOpenedScheme('msteams'), false)
  assert.equal(alwaysOpenedScheme('mailto'), true)
  assert.equal(alwaysOpenedScheme('msteams'), false)
})
