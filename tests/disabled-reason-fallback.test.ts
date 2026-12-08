/**
 * @kind regression
 *
 * When the shell cannot draw the reason where it would be readable, it must not draw half of it. The
 * fallback is the browser's own tooltip: same key, same sentence, painted above the page view at any
 * window size. This reads the component as source because the decision lives in a layout effect.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const source = (): string => readFileSync(path.join(REPO_ROOT, 'src/renderer/src/disabled-reason.tsx'), 'utf8')

test('a tip with nowhere to go becomes the control\'s native title', () => {
  const text = source()
  assert.match(text, /if \(placed === null\)/, 'the null answer has to be handled, not ignored')
  assert.match(text, /setAttribute\('title', tip\.text\)/, 'the same sentence, not a second one')
})

test('the native title is removed again, so a hover does not keep explaining', () => {
  const text = source()
  const hide = text.slice(text.indexOf('const hide = (): void => {'), text.indexOf('const over = (event'))
  assert.match(hide, /removeAttribute\('title'\)/, 'a title left behind arrives without the two-second wait')
  assert.match(text, /tip\.element\.removeAttribute\('title'\)/, 'drawing the tip again also clears it')
})
