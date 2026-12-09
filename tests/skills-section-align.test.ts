/**
 * @kind regression
 *
 * Three sections on the skills page, three different left edges. The owner saw two boxes that did not line
 * up; the cause was not the cards but twelve pixels of side padding on two of the three sections, and that
 * padding was invisible because the section's background was the page's own colour. So what showed up on
 * screen was "these cards are indented" with no visible reason for it - the kind of defect a reader of the
 * CSS cannot see, because the property that caused it is a colour declaration that draws nothing.
 *
 * The numbers here are the whole fix, which is why they are asserted rather than left to a screenshot:
 * vertical padding stays (the sections keep their spacing), horizontal padding is gone (the cards share the
 * page's content edge), and the invisible background is gone with it. An "aligned" that comes from eyeballing
 * a window cannot tell "all three are flush" from "all three are indented by 12".
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const css = readFileSync(join(root, 'src/renderer/src/styles.css'), 'utf8')

/** The body of one rule, found by the start of its selector, up to its closing brace. */
const rule = (selector: string): string => {
  const at = css.indexOf(`${selector} {`)
  assert.ok(at >= 0, `the rule "${selector}" moved; update this check`)
  const end = css.indexOf('}', at)
  assert.ok(end > at, `the rule "${selector}" does not close`)
  return css.slice(at, end)
}

test('the two sections that were indented take no horizontal padding', () => {
  const block = rule('.skills-made, .skills-lessons')
  assert.match(block, /padding: 12px 0;/, 'the sections must keep their vertical padding and drop the sides')
  assert.doesNotMatch(block, /padding: 12px;/, 'all four sides are back, so the cards are indented again')
})

test('the invisible background is gone, not merely kept with a comment', () => {
  // It was var(--surface-secondary), the same colour `.skills-page` paints, so it was never visible - only
  // its padding was. Keeping it would leave a declaration that looks like a band and draws nothing.
  const block = rule('.skills-made, .skills-lessons')
  assert.doesNotMatch(block, /background:/, 'a background that matches the page colour is a dead declaration')
  assert.match(rule('.skills-page'), /background: var\(--surface-secondary\)/, 'this check assumes the page colour it compared against')
})

test('the section that was already flush stays flush, and the page body keeps its edge', () => {
  assert.doesNotMatch(rule('.skills-owned'), /padding:/, 'the un-padded section grew padding')
  const body = rule('.skills-page-body')
  assert.match(body, /padding: 0 24px 24px;/, 'the page body no longer sets the content edge these sections align to')
  assert.match(body, /gap: 16px;/, 'the vertical rhythm between sections changed')
})
