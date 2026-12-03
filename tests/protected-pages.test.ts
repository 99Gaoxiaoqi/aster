/**
 * @kind regression
 *
 * The Web Store is protected from every content blocker. The concrete failure this pins: after
 * installing uBlock Origin Lite, a second store page stopped wiring its Add button because the
 * blocker removed the store's own scripts - the page looked fine and the click did nothing.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { protectedFromExtensions } from '../src/main/extensions/protected-pages'

test('the Web Store and the old store path are protected, everything else is not', () => {
  assert.equal(protectedFromExtensions('https://chromewebstore.google.com/detail/x/abc'), true)
  assert.equal(protectedFromExtensions('https://chromewebstore.google.com/'), true)
  assert.equal(protectedFromExtensions('https://chrome.google.com/webstore/detail/x/abc'), true)
  assert.equal(protectedFromExtensions('https://chrome.google.com/other'), false)
  assert.equal(protectedFromExtensions('https://example.com/chromewebstore.google.com'), false)
  assert.equal(protectedFromExtensions('not a url'), false)
  assert.equal(protectedFromExtensions('http://127.0.0.1:9444/banner.png'), false)
})
