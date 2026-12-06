/**
 * @kind regression
 *
 * When the agent's overlay may exist on screen, and where its one interactive pill sits.
 *
 * The failures these cover are all silent drawings: a dock over a full-screen video, a dock floating on
 * a window that was minimised, a pill pushed half outside a narrow page. None throws; the screen just
 * shows something that is not true.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { AGENT_DOCK, dockRect, overlayVisible } from '../src/shared/agent-visuals'
import type { Rect } from '../src/shared/types'

const AREA: Rect = { x: 40, y: 60, width: 1000, height: 700 }
const normal = {
  windowVisible: true,
  minimized: false,
  fullscreen: false,
  pageHidden: false,
  covered: false,
  pageArea: AREA
}

test('the overlay is allowed only on a visible, non-full-screen page that no card covers', () => {
  assert.equal(overlayVisible(normal), true)
  assert.equal(overlayVisible({ ...normal, minimized: true }), false)
  assert.equal(overlayVisible({ ...normal, windowVisible: false }), false)
  assert.equal(overlayVisible({ ...normal, fullscreen: true }), false, 'a full-screen video has nothing floating over it')
  assert.equal(overlayVisible({ ...normal, pageHidden: true }), false, 'a modal hides the page and the overlay with it')
  assert.equal(overlayVisible({ ...normal, covered: true }), false)
  assert.equal(overlayVisible({ ...normal, pageArea: null }), false, 'no page, no place to draw')
})

test('a page narrower than the pill cannot host the dock', () => {
  assert.equal(overlayVisible({ ...normal, pageArea: { x: 0, y: 0, width: AGENT_DOCK.minWidth - 1, height: 500 } }), false)
  assert.equal(dockRect({ x: 0, y: 0, width: AGENT_DOCK.minWidth - 1, height: 500 }, 300), null)
})

test('the pill is centred on the page and inset from its foot, shadow room included', () => {
  const rect = dockRect(AREA, 320)
  assert.ok(rect)
  assert.equal(rect.width, 320)
  assert.equal(rect.x, 40 + (1000 - 320) / 2)
  assert.equal(rect.height, AGENT_DOCK.height + 2 * AGENT_DOCK.margin)
  assert.equal(
    rect.y + AGENT_DOCK.margin + AGENT_DOCK.height + AGENT_DOCK.inset,
    AREA.y + AREA.height,
    'the pill sits inset from the page foot, shadow room above it'
  )
})

test('a measured width beyond the cap is capped, and a narrow page never lets the pill hang out', () => {
  assert.equal(dockRect(AREA, 10_000)?.width, AGENT_DOCK.maxWidth)
  const narrow: Rect = { x: 0, y: 0, width: 260, height: 400 }
  const rect = dockRect(narrow, 500)
  assert.ok(rect)
  assert.equal(rect.x, AGENT_DOCK.margin)
  assert.equal(rect.width, 260 - 2 * AGENT_DOCK.margin)
})
