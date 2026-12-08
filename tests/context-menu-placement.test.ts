/**
 * @kind behavior
 *
 * The tab strip's right-click menu is drawn by this renderer, in the sidebar column, and the page's
 * rectangle starts 8px after that column. A menu opened near the column's right edge used to keep its
 * rows over the page - where the native view paints over them, so the last rows were unclickable.
 *
 * The window is still a limit: whichever right edge is nearer wins, so a narrow window cannot push the
 * menu off the screen to satisfy the page.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { place } from '../src/renderer/src/context-menu.js'

const window = { width: 1440, height: 920 }
const page = { left: 256, top: 54, right: 1440, bottom: 920 }

test('a menu opened at the column edge stops at the page, not past it', () => {
  const { x } = place({ x: 200, y: 300 }, 208, 4, window, page)
  assert.ok(x + 208 <= page.left - 4, `the menu ends at ${x + 208}, past the page's ${page.left}px edge`)
})

test('a menu with room stays where the pointer is', () => {
  const { x, y } = place({ x: 20, y: 300 }, 208, 4, window, page)
  assert.equal(x, 20)
  assert.equal(y, 300)
})

test('the window still wins when it is narrower than the page gap', () => {
  const narrowWindow = { width: 200, height: 400 }
  const narrowPage = { left: 120, top: 54, right: 200, bottom: 400 }
  const { x } = place({ x: 150, y: 100 }, 208, 4, narrowWindow, narrowPage)
  assert.equal(x, 4, 'a menu pushed off the left edge is not a menu')
})

test('with no page measured the menu is clamped to the window, as before', () => {
  const { x } = place({ x: 1400, y: 100 }, 208, 4, window, null)
  assert.equal(x, 1440 - 208 - 4)
})
