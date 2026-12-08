/**
 * @kind regression
 *
 * The Quick Look card's arithmetic and its click rule.
 *
 * Both are pure because both have cases that are expensive to reach in a window: a page narrower than
 * the card's side room, a link box reported from outside the page, a click with a modifier held. Each
 * of those is a visual failure that looks like a bug in the view rather than a bug in the numbers.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  QUICK_LOOK,
  behindRect,
  cardRect,
  controlsRect,
  linkClickReportOf,
  opensQuickLook,
  originRect,
  quickLookKey,
  quickLookLayout
} from '../src/shared/quick-look'
import { EMPTY_MENU_CONTEXT, menuItemsFor } from '../src/shared/context-menu'
import type { Rect } from '../src/shared/types'

const AREA: Rect = { x: 0, y: 0, width: 1000, height: 800 }

test('the card is 80 % of the page, centred, with room on both sides for its controls', () => {
  const card = cardRect(AREA)
  assert.equal(card.width, 800)
  assert.equal(card.x, 100, 'centred: (1000 - 800) / 2')
  assert.equal(card.y, QUICK_LOOK.margin)
  assert.equal(card.height, 800 - 2 * QUICK_LOOK.margin)
})

test('a narrow page gives the card the width that is left after the controls', () => {
  const card = cardRect({ x: 0, y: 0, width: 400, height: 500 })
  assert.equal(card.width, 400 - 2 * QUICK_LOOK.sideRoom)
  assert.equal(card.x, QUICK_LOOK.sideRoom)
  const controls = controlsRect(card)
  assert.equal(controls.x + controls.width, 400, 'the controls end exactly at the page edge')
})

test('the controls column starts just right of the card and is capped in height', () => {
  const controls = controlsRect({ x: 100, y: 12, width: 800, height: 776 })
  assert.equal(controls.x, 100 + 800 + QUICK_LOOK.controlsGap)
  assert.equal(controls.width, QUICK_LOOK.sideRoom - QUICK_LOOK.controlsGap)
  assert.equal(controls.height, QUICK_LOOK.controlsHeight)
  const short = controlsRect({ x: 0, y: 0, width: 100, height: 40 })
  assert.equal(short.height, 40, 'a short card does not let its controls overflow it')
})

test('the page behind the card is .97 of itself, about its centre', () => {
  const behind = behindRect(AREA)
  assert.equal(behind.width, 970)
  assert.equal(behind.height, 776)
  assert.equal(behind.x, 15)
  assert.equal(behind.y, 12)
  assert.ok(behind.width < AREA.width && behind.height < AREA.height)
})

test('without a link the card grows from the middle of the page', () => {
  const origin = originRect(null, AREA)
  assert.deepEqual(origin, { x: 476, y: 384, width: 48, height: 32 })
})

test('a link box is kept inside the page', () => {
  const inside = originRect({ x: 20, y: 30, width: 90, height: 18 }, AREA)
  assert.deepEqual(inside, { x: 20, y: 30, width: 90, height: 18 })

  const outside = originRect({ x: 990, y: -50, width: 120, height: 18 }, AREA)
  assert.equal(outside.x, 880, 'clamped so the whole box stays inside')
  assert.equal(outside.y, 0)
  assert.equal(outside.width, 120)

  const zero = originRect({ x: 10, y: 10, width: 0, height: 0 }, AREA)
  assert.equal(zero.width, 48, 'a zero-width box means "no usable origin"')
})

test('one call returns the four rectangles the view needs', () => {
  const layout = quickLookLayout(AREA, { x: 10, y: 20, width: 60, height: 20 })
  assert.deepEqual(layout.card, cardRect(AREA))
  assert.deepEqual(layout.controls, controlsRect(layout.card))
  assert.deepEqual(layout.behind, behindRect(AREA))
  assert.deepEqual(layout.origin, originRect({ x: 10, y: 20, width: 60, height: 20 }, AREA))
})

test('a plain click on a web link is looked at only when the setting is on', () => {
  const plain = { url: 'https://example.test/a', button: 0, modifier: false }
  assert.equal(opensQuickLook(false, plain), false, 'off by default means off')
  assert.equal(opensQuickLook(true, plain), true)
  assert.equal(opensQuickLook(true, { ...plain, modifier: true }), false, 'Ctrl-click keeps its own meaning')
  assert.equal(opensQuickLook(true, { ...plain, button: 1 }), false, 'middle click still opens a tab')
  assert.equal(opensQuickLook(true, { ...plain, url: 'ftp://example.test/a' }), false)
  assert.equal(opensQuickLook(true, { ...plain, url: 'javascript:alert(1)' }), false)
  assert.equal(opensQuickLook(true, { ...plain, url: 'not a url' }), false)
})

test('a click report from a page is validated before it names anything', () => {
  const good = { url: 'https://example.test/a', rect: { x: 1, y: 2, width: 30, height: 12 } }
  assert.deepEqual(linkClickReportOf(good), good)
  assert.equal(linkClickReportOf(null), null)
  assert.equal(linkClickReportOf({ url: 'javascript:alert(1)', rect: good.rect }), null)
  assert.equal(linkClickReportOf({ url: good.url, rect: { x: 1, y: 2, width: 0, height: 12 } }), null)
  assert.equal(linkClickReportOf({ url: good.url, rect: { x: 1, y: 2, width: 30 } }), null)
  assert.equal(linkClickReportOf({ url: good.url, rect: { x: '1', y: 2, width: 30, height: 12 } }), null)
  assert.equal(linkClickReportOf({ url: `https://e.test/${'a'.repeat(5000)}`, rect: good.rect }), null)
})

test('the link menu offers the card only when it was opened on a link', () => {
  const withLink = menuItemsFor('link', { ...EMPTY_MENU_CONTEXT, hasTab: true, linkUrl: 'https://a.test/' })
  const row = withLink.find((item) => item.kind === 'quickLook')
  assert.ok(row, 'the link menu has no Quick Look row')
  // The row's copy is bilingual now; this file pins the Chinese wording the menu has always shown.
  assert.equal(row.label.zh, '在速览中打开')
  // Without an address there is nothing to look at, and the row is absent rather than enabled and empty.
  const noLink = menuItemsFor('link', { ...EMPTY_MENU_CONTEXT, hasTab: true })
  assert.equal(noLink.some((item) => item.kind === 'quickLook'), false)
})

test('Esc and Ctrl/Cmd+W close the card, Ctrl/Cmd+O promotes it, and nothing else acts', () => {
  // `before-input-event` cannot be reached from a CDP key event, so this rule is where the keyboard
  // contract is actually pinned; the view only carries out the answer.
  assert.equal(quickLookKey({ key: 'Escape', control: false, meta: false }), 'close')
  assert.equal(quickLookKey({ key: 'w', control: true, meta: false }), 'close')
  assert.equal(quickLookKey({ key: 'W', control: false, meta: true }), 'close', 'Cmd+W on macOS')
  assert.equal(quickLookKey({ key: 'o', control: true, meta: false }), 'promote', 'the control page advertises Ctrl+O')
  assert.equal(quickLookKey({ key: 'O', control: false, meta: true }), 'promote', 'Cmd+O on macOS')
  assert.equal(quickLookKey({ key: 'w', control: false, meta: false }), null, 'a typed w is not a shortcut')
  assert.equal(quickLookKey({ key: 'o', control: false, meta: false }), null, 'a typed o is not a shortcut')
  assert.equal(quickLookKey({ key: 'Enter', control: false, meta: false }), null)
})
