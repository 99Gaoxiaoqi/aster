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
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { menuBounds, place } from '../src/renderer/src/context-menu.js'

const window = { width: 1440, height: 920 }
const page = { left: 256, top: 54, right: 1440, bottom: 920 }

test('a menu opened at the column edge stops at the page, not past it', () => {
  const { x } = place({ x: 200, y: 300 }, { width: 208, height: 128 }, window, page)
  assert.ok(x + 208 <= page.left - 4, `the menu ends at ${x + 208}, past the page's ${page.left}px edge`)
})

test('a menu with room stays where the pointer is', () => {
  const { x, y } = place({ x: 20, y: 300 }, { width: 208, height: 128 }, window, page)
  assert.equal(x, 20)
  assert.equal(y, 300)
})

test('the window still wins when it is narrower than the page gap', () => {
  const narrowWindow = { width: 200, height: 400 }
  const narrowPage = { left: 120, top: 54, right: 200, bottom: 400 }
  const { x } = place({ x: 150, y: 100 }, { width: 208, height: 128 }, narrowWindow, narrowPage)
  assert.equal(x, 4, 'a menu pushed off the left edge is not a menu')
})

test('with no page measured the menu is clamped to the window, as before', () => {
  const { x } = place({ x: 1400, y: 100 }, { width: 208, height: 128 }, window, null)
  assert.equal(x, 1440 - 208 - 4)
})

/**
 * The height is measured now, so these are the numbers a real ten-row menu reports: 323 as laid out, and
 * 296 as `rows * 28 + 16` used to guess. The menu is opened low enough that the clamp decides the top, which
 * is the only place the two answers differ - and there they differ by 27px, the separators and the border.
 */
test('the top comes from the measured height, not from counting rows', () => {
  const measured = place({ x: 20, y: 900 }, { width: 208, height: 323 }, window, null)
  assert.equal(measured.y, 920 - 323 - 4)
  const estimated = place({ x: 20, y: 900 }, { width: 208, height: 10 * 28 + 16 }, window, null)
  assert.equal(estimated.y, 920 - 296 - 4)
  assert.equal(estimated.y - measured.y, 27, 'an estimate that is 27px short leaves the last rows off the screen')
})

test('the widest the menu may be still fits the sidebar', () => {
  // 244 is the ceiling `MENU_MAX_WIDTH` allows; at the page's edge the menu must end at 252, not 256.
  const { x } = place({ x: 200, y: 300 }, { width: 244, height: 128 }, window, page)
  assert.ok(x + 244 <= page.left - 4, `the widest menu ends at ${x + 244}, past ${page.left - 4}`)
  assert.equal(x, 8)
})

/**
 * The pure function can only be as good as its input, so the input is checked too: the component has to hand
 * `place` the box it measured. The old call passed `items.length` and let the callee multiply by 28, which is
 * the exact shape this gate exists to keep out.
 */
test('the component positions the menu from the box it measured, never from a row count', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'the runner must pass ASTER_REPO_ROOT')
  const source = readFileSync(path.join(root, 'src/renderer/src/context-menu.tsx'), 'utf8')
  assert.match(source, /useLayoutEffect\(/, 'the size is measured after layout, not during render')
  // The fractional rect, rounded up: the grid gives the menu a 236.23px box, `offsetWidth` rounds that down to
  // 236, and positioning by 236 leaves 0.23px of the menu past the clamp - measured in the window.
  assert.ok(source.includes('getBoundingClientRect()'), 'the measured box is the fractional rect')
  assert.match(source, /Math\.ceil\(box\.width\)/, 'the width is rounded up, never down')
  assert.match(source, /Math\.ceil\(box\.height\)/, 'the height is rounded up too, or the bottom edge inherits the same fraction')
  assert.match(source, /place\(\s*point,\s*size,/, 'place is given the measured size')
  assert.doesNotMatch(source, /place\([^)]*items\.length/, 'a row count is not a height')
  // The comment above `place` still names the old formula - that is the record of what was wrong. What must
  // not come back is the arithmetic itself.
  assert.doesNotMatch(source, /const height = rows \* 28/, 'the row-count estimate has to stay gone')
  // Invisible for the first pass, so the menu never appears at an estimated position and then jumps.
  assert.match(source, /visibility: position === null \? 'hidden' : 'visible'/)
})

/**
 * The width ceiling is not the menu's number to own: today the sidebar is 248px wide, so 244 happens to be
 * right, but a menu that hard-codes it goes wrong silently the day the sidebar changes - the peek card
 * already paid for that lesson. `menuBounds` is the single source both the clamp and the ceiling read.
 */
test('the width ceiling comes from the sidebar, not from a number in the menu', () => {
  const standard = menuBounds(window, page)
  assert.equal(standard.rightLimit, page.left - 4)
  assert.equal(standard.maxWidth, standard.rightLimit - 8)

  const widerSidebar = menuBounds(window, { ...page, left: 280 })
  assert.equal(widerSidebar.maxWidth, 268, 'a wider sidebar gives the menu more room, with no other edit')

  // A sidebar too narrow for the minimum cannot make the menu smaller than readable: the floor wins, and
  // `place` then pushes the menu to x=4 rather than off the left edge.
  const cramped = menuBounds(window, { ...page, left: 200 })
  assert.equal(cramped.maxWidth, 208)
  assert.equal(place({ x: 100, y: 100 }, { width: cramped.maxWidth, height: 128 }, window, { ...page, left: 200 }).x, 4)
})

/**
 * The measurement above is only correct while this menu's entrance animation has no scale: a scaled first
 * frame would report a smaller box, and the menu would be positioned by a number that is not its size. A
 * comment asking the next person to check is not a check - this is.
 */
test('the menu animates without scaling, which is what makes the rect a safe measurement', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'the runner must pass ASTER_REPO_ROOT')
  const css = readFileSync(path.join(root, 'src/renderer/src/styles.css'), 'utf8')

  const framesAt = css.indexOf('@keyframes motion-drop')
  assert.ok(framesAt >= 0, 'motion-drop must still exist; the menu entrance is built on it')
  // The whole block, brace-matched: slicing to the first '}' stops at the end of the *first* keyframe, so a
  // `scale` added to a second one would be outside the text this reads - a gate that misses the case it exists
  // for. Verified by putting `scale(.9)` into a `to` keyframe and watching this go red.
  const openAt = css.indexOf('{', framesAt)
  let depth = 0
  let closeAt = -1
  for (let i = openAt; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    else if (css[i] === '}') {
      depth -= 1
      if (depth === 0) {
        closeAt = i
        break
      }
    }
  }
  assert.ok(closeAt > openAt, 'the motion-drop block must close')
  const frames = css.slice(openAt, closeAt + 1)
  assert.doesNotMatch(frames, /scale/, 'a scaling entrance makes the measured rect smaller than the menu')

  // The rule that gives the menu its animation, read as a block: its selector list, then its declarations.
  const menuAt = css.indexOf('.context-menu')
  assert.ok(menuAt >= 0, 'the .context-menu rule must exist')
  const open = css.indexOf('{', menuAt)
  const rule = css.slice(css.lastIndexOf('\n', menuAt) + 1, css.indexOf('}', open))
  assert.match(rule, /animation: motion-drop/, 'the menu still enters with motion-drop')
  assert.doesNotMatch(rule, /motion-(pop|palette)/, 'motion-pop scales, and scaling breaks the measurement')
})
