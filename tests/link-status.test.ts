import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LINK_STATUS,
  linkStatusText,
  placeLinkStatus,
  type LinkStatusBox
} from '../src/shared/link-status.js'

/**
 * @kind behavior
 *
 * The status pill has two jobs and both are invisible in a screenshot until they are wrong: it must say
 * what the link is, in letters a person can read, and it must never sit under the pointer that summoned
 * it - a native view over a page cannot pass a click through, so being under the pointer is being in the
 * way of the page.
 */

const page = (width = 1000, height = 800): LinkStatusBox => ({ x: 0, y: 0, width, height })

test('a Chinese path reads as Chinese, and the scheme survives', () => {
  assert.equal(
    linkStatusText('https://example.test/%E4%B8%AD%E6%96%87/%E9%A1%B5%E9%9D%A2'),
    'https://example.test/中文/页面'
  )
  assert.equal(linkStatusText('http://example.test/a'), 'http://example.test/a')
})

test('credentials are removed, and a broken escape is left alone', () => {
  assert.equal(linkStatusText('https://user:secret@example.test/path'), 'https://example.test/path')
  assert.equal(linkStatusText('https://example.test/100%25'), 'https://example.test/100%25')
  assert.equal(linkStatusText('https://example.test/%E0%A4%A'), 'https://example.test/%E0%A4%A')
})

test('a decoded control or direction mark stays encoded, so it cannot change the address around it', () => {
  // %0A is a newline; %E2%80%8E is a left-to-right mark.
  assert.equal(linkStatusText('https://example.test/a%0Ab'), 'https://example.test/a%0Ab')
  assert.equal(linkStatusText('https://example.test/a%E2%80%8Eb'), 'https://example.test/a%E2%80%8Eb')
})

test('the pill rests at the bottom-left when the pointer is elsewhere', () => {
  const box = placeLinkStatus({ area: page(), width: 200, widened: false, pointer: { x: 500, y: 300 } })
  assert.deepEqual(box, { x: 0, y: 752, width: 216, height: LINK_STATUS.pillHeight + 2 * LINK_STATUS.shadowRoom })
})

test('the pointer at that corner turns the pill to the other one', () => {
  const box = placeLinkStatus({ area: page(), width: 200, widened: false, pointer: { x: 10, y: 780 } })
  assert.equal(box?.x, 784)
  assert.equal(box?.width, 216)
})

test('with no room clear of the pointer, the pill does not show rather than block a click', () => {
  const narrow = page(200, 400)
  // 300px wide, 200px of pill: both corners are under a pointer left of centre.
  const box = placeLinkStatus({ area: page(300, 400), width: 200, widened: false, pointer: { x: 150, y: 390 } })
  assert.equal(box, null)
  const tiny = placeLinkStatus({ area: narrow, width: 120, widened: false, pointer: { x: 100, y: 390 } })
  assert.equal(tiny, null)
})

test('a long address gets a third of the page first, then the page width', () => {
  const narrow = placeLinkStatus({ area: page(), width: 900, widened: false, pointer: null })
  assert.equal(narrow?.width, Math.ceil(Math.max(280, 1000 / 3)))
  const wide = placeLinkStatus({ area: page(), width: 900, widened: true, pointer: null })
  assert.equal(wide?.width, 916)
})

test('a page shorter than the pill and its shadow has nowhere to show it', () => {
  assert.equal(placeLinkStatus({ area: page(800, 30), width: 200, widened: false, pointer: null }), null)
})
