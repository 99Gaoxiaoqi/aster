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
 * The layout numbers, for the record: GAP 8, window 20, PANEL_RADIUS = 20 - 8 = 12, toolbar row 40, controls 32.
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

test('the gap between the panels is one ladder step, and the sidebar sits on the frame', () => {
  const css = read('src/renderer/src/styles.css')
  assert.match(css, /--panel-gap:\s*8px/, 'the panel gap moved away from 8')
  assert.match(css, /padding:\s*var\(--panel-gap\) var\(--panel-gap\) var\(--panel-gap\) 0/, 'the sidebar is no longer flush to the window edge')
})

/**
 * The topbar emits two children - the address row and the window controls - on one explicit row.
 * With a two-column grid and no explicit rows the second one wraps onto an implicit row, over the
 * sidebar, and the window controls (including the Agent toggle) stop being where they look like
 * they are. That happened on 2026-12-05: the Agent toggle sat at x=12,y=52 over the space switcher.
 *
 * The pins row that once needed a second explicit row is gone: saved pages are chips inside the
 * sidebar now, so the topbar must stay one row and must not mount the strip again.
 */
test('the topbar is one explicit row, and the pins strip is not part of it', () => {
  const css = read('src/renderer/src/styles.css')
  const topbar = /\.topbar\s*\{[^}]*\}/.exec(css)?.[0] ?? ''
  assert.match(topbar, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/, 'the topbar lost its two columns')
  assert.match(topbar, /grid-template-rows:\s*var\(--top-height\)/, 'the topbar is no longer one 46px row')
  assert.doesNotMatch(topbar, /grid-template-rows:[^;]*auto/, 'a second topbar row came back')
  const topActions = /\.top-actions\s*\{[^}]*\}/.exec(css)?.[0] ?? ''
  assert.match(topActions, /grid-row:\s*1/, 'the window controls can wrap again')
  assert.match(topActions, /grid-column:\s*2/, 'the window controls can land in the left column')
  assert.equal(/\.pins\s*\{/.test(css), false, 'the removed pins strip still has a rule')
  assert.match(css, /\.shell\s*\{[^}]*grid-template-rows:\s*auto\s+minmax\(0,\s*1fr\)/, 'the shell still assumes a fixed-height topbar')

  const chrome = read('src/renderer/src/chrome.tsx')
  const topbarMarkup = /<header className="topbar">[\s\S]*?<\/header>/.exec(chrome)?.[0] ?? ''
  const sidebarMarkup = /<aside className="sidebar">[\s\S]*?<\/aside>/.exec(chrome)?.[0] ?? ''
  assert.equal(topbarMarkup.includes('<Pins />'), false, 'the pins strip is back inside the topbar')
  assert.ok(sidebarMarkup.includes('<Pins />'), 'the pin chips left the sidebar, so nothing renders them')
})

/**
 * `.space-list` is absolutely positioned with `top:100%`; it only lands under the switcher when an
 * ancestor is a positioning context. Without one it resolved against the viewport and opened below
 * the window (observed 2026-12-05: y=924 in a 920px viewport).
 */
test('the space switcher is the space list\'s positioning context', () => {
  const css = read('src/renderer/src/styles.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const bar = /^\.spaces-bar\s*\{[^}]*\}/m.exec(css)?.[0] ?? ''
  const list = /^\.space-list\s*\{[^}]*\}/m.exec(css)?.[0] ?? ''
  assert.match(list, /position:\s*absolute/, 'the list moved into the flow; this test no longer applies')
  assert.match(bar, /position:\s*relative/, 'the space list can resolve against the viewport again')
  assert.doesNotMatch(bar, /overflow(-x)?:\s*(auto|hidden|scroll)/, 'a scroll container clips the space list to the bar')
})

/**
 * The space switcher names the set of tabs the sidebar shows, so it belongs in the sidebar-width
 * head of the topbar (the same band as the window controls), not as the first row of the workspace.
 * When it was a sidebar/workspace row it overlapped the Agent toggle after the topbar wrapped.
 */
test('the space switcher is rendered by the topbar, not inside the workspace sidebar', () => {
  const chrome = read('src/renderer/src/chrome.tsx')
  const topbar = /<header className="topbar">[\s\S]*?<\/header>/.exec(chrome)?.[0] ?? ''
  const sidebar = /<aside className="sidebar">[\s\S]*?<\/aside>/.exec(chrome)?.[0] ?? ''
  assert.ok(topbar.includes('<SpacesBar />'), 'the topbar no longer renders the space switcher')
  assert.equal(sidebar.includes('<SpacesBar />'), false, 'the space switcher moved back into the workspace')
})
