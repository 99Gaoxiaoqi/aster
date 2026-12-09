/**
 * @kind regression
 *
 * A focus ring appears for a keyboard user, not for a mouse click, and one focus draws one ring.
 *
 * Two facts make this a module rather than a selector fix:
 * - `:focus-visible` is true for a text field under a mouse click too (measured with CDP in the real
 *   window), so CSS alone cannot tell the two users apart;
 * - the composer and the address bar are groups around a field, and both used to draw a ring around the
 *   group *and* inherit the global ring on the field, which is the double ring the owner saw.
 *
 * So the rules below are pinned: the modality module that sets `<html data-input>`, the gating of exactly
 * the two field selectors, and the group-level ring with its inner field suppressed. What is not pinned
 * here is the computed style in a live window - that is the tester's reading, with a command and a unit.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { isNavigationKey } from '../src/renderer/src/focus-modality'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const styles = readFileSync(join(root, 'src/renderer/src/styles.css'), 'utf8')
const main = readFileSync(join(root, 'src/renderer/src/main.tsx'), 'utf8')

test('only navigation keys count as keyboard navigation', () => {
  for (const key of ['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']) {
    assert.equal(isNavigationKey(key), true, `${key} is navigation`)
  }
  // The one that matters most: typing a letter must not light a ring around the card being typed in.
  for (const key of ['a', 'Z', 'Enter', ' ', 'Escape', 'Shift', 'Backspace']) {
    assert.equal(isNavigationKey(key), false, `${key} is input or an action, not navigation`)
  }
})

test('the renderer installs the modality once, before rendering', () => {
  assert.match(main, /installFocusModality\(\)/, 'nothing sets data-input, so every ring is dark')
  assert.ok(
    main.indexOf('installFocusModality()') < main.indexOf('createRoot('),
    'the first render can paint before the modality exists'
  )
})

test('the global ring gates the two text fields and only those', () => {
  // input/textarea carry the attribute prefix; buttons and links keep their own :focus-visible, which is
  // already keyboard-only.
  assert.match(styles, /\[data-input="keyboard"\] input:focus-visible/)
  assert.match(styles, /\[data-input="keyboard"\] textarea:focus-visible/)
  assert.doesNotMatch(styles, /^input:focus-visible,$/m, 'a bare input rule still rings on a mouse click')
  assert.doesNotMatch(styles, /^textarea:focus-visible,$/m, 'a bare textarea rule still rings on a mouse click')
  assert.match(styles, /^button:focus-visible,$/m)
})

test('each group draws the keyboard ring and its field draws none', () => {
  for (const group of ['composer', 'address']) {
    assert.match(
      styles,
      new RegExp(`\\[data-input="keyboard"\\] \\.${group}:focus-within \\{ outline: 2px solid var\\(--accent\\)`),
      `${group} does not draw a ring for a keyboard user`
    )
    assert.match(
      styles,
      new RegExp(`\\[data-input="keyboard"\\] \\.${group} (textarea|input):focus-visible \\{ outline: 0`),
      `${group}'s field still draws its own ring, so one focus shows two`
    )
  }
  // The mouse half: the group keeps its border tint and draws no outline at all.
  assert.match(styles, /^\.composer:focus-within \{ border-color: var\(--accent-line\); \}$/m)
})
