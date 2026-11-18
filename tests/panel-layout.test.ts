import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string) => readFileSync(join(root, relative), 'utf8')

/**
 * The card layout is one design in two processes: the stylesheet draws the card, and main shapes the native
 * page view that sits inside it. A radius that only one of them knows is a seam you can see - and it is the
 * kind of seam that survives review, because each half looks right on its own.
 *
 * Kaze's numbers, for the record: GAP 6, window 16, PANEL_RADIUS = 16 - 6 = 10, toolbar row 40, controls 32.
 */
test('the panel radius in the stylesheet and in main are the same number', () => {
  const css = read('src/renderer/src/styles.css')
  const manager = read('src/main/browser-manager.ts')
  const cssRadius = /--panel-radius:\s*(\d+)px/.exec(css)
  const mainRadius = /const PANEL_RADIUS = (\d+)/.exec(manager)
  assert.ok(cssRadius, 'the stylesheet no longer defines --panel-radius')
  assert.ok(mainRadius, 'main no longer defines PANEL_RADIUS')
  assert.equal(mainRadius[1], cssRadius[1], 'the page view and the card would have different corners')
})

test('the page view is rounded by main, since CSS cannot clip a native view', () => {
  const manager = read('src/main/browser-manager.ts')
  assert.match(manager, /view\.setBorderRadius\(PANEL_RADIUS\)/, 'nothing rounds the page view any more')
})

test('the gap between the panels is Kaze\'s 6, and the sidebar sits on the frame', () => {
  const css = read('src/renderer/src/styles.css')
  assert.match(css, /--panel-gap:\s*6px/, 'the panel gap moved away from 6')
  assert.match(css, /padding:\s*var\(--panel-gap\) var\(--panel-gap\) var\(--panel-gap\) 0/, 'the sidebar is no longer flush to the window edge')
})