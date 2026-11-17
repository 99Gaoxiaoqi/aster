/**
 * @kind regression
 *
 * The wake budget decides on a view of the tabs, and the two defects in this area were both in building that
 * view - not in the decision. Tests of the decision stayed green through both.
 *
 *   1. `pinned: false` for every tab: "a pinned tab is never suspended" existed in tests and nowhere else.
 *   2. `pinned: pinnedUrls.includes(record.suspendedUrl ?? '')`: an awake tab's `suspendedUrl` is null, so
 *      this compared against the empty string and was false for every real pin. The fix for the first
 *      defect did nothing, and it looked exactly like a fix.
 *
 * The assertions below are therefore about the view: an awake pinned tab must come out pinned, because the
 * only tabs that can be suspended are the awake ones.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { recordUrl, wakeTabView, type WakeRecord } from '../src/main/wake-tab-view.js'

const tab = (over: Partial<WakeRecord> = {}): WakeRecord => ({
  id: 1,
  agent: false,
  suspendedUrl: null,
  url: 'https://example.com/a',
  lastActiveAt: 1000,
  ...over
})

test('an awake tab is pinned when its current url is pinned', () => {
  // This is the case that was broken: null suspendedUrl + a pinned tab.
  const view = wakeTabView([tab({ suspendedUrl: null, url: 'https://example.com/a' })], ['https://example.com/a'])
  assert.equal(view[0]?.awake, true)
  assert.equal(view[0]?.pinned, true)
})

test('a suspended tab is pinned by the url it went to sleep at', () => {
  const view = wakeTabView(
    [tab({ suspendedUrl: 'https://example.com/a', url: 'about:blank' })],
    ['https://example.com/a']
  )
  assert.equal(view[0]?.awake, false)
  assert.equal(view[0]?.pinned, true)
})

test('no pins means nothing is pinned, and an empty pinned url never matches', () => {
  const view = wakeTabView([tab(), tab({ id: 2, suspendedUrl: null, url: '' })], [])
  assert.deepEqual(view.map((entry) => entry.pinned), [false, false])
  // `includes('')` would be true for the empty url, which is how the second defect stayed invisible.
  const withEmptyPin = wakeTabView([tab({ url: '' })], [''])
  assert.equal(withEmptyPin[0]?.pinned, false)
})

test('a pin is matched on the whole url, not on the origin', () => {
  // "固定此页" is about the page that was pinned. Protecting every page of that site is a different promise.
  const view = wakeTabView([tab({ url: 'https://example.com/other' })], ['https://example.com/a'])
  assert.equal(view[0]?.pinned, false)
})

test('the url a record is about is never the empty string when it has one', () => {
  assert.equal(recordUrl(tab({ suspendedUrl: null, url: 'https://a/' })), 'https://a/')
  assert.equal(recordUrl(tab({ suspendedUrl: 'https://b/', url: 'about:blank' })), 'https://b/')
})

test('ids become strings, because the budget keys by string', () => {
  const view = wakeTabView([tab({ id: 42 })], [])
  assert.equal(view[0]?.id, '42')
})
