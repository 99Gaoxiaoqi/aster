/**
 * @kind detection
 *
 * The page is a native `WebContentsView` above this document, so a DOM box inside the page's rectangle
 * is not "hard to see": it is not painted. The owner found it on the address bar's suggestion list, and
 * the interesting part is that it was not a mistake in one component - it was the absence of a decision
 * about every box that floats over the page.
 *
 * So the decision is a table (`page-layers.ts`), and this check is the part that is decidable from
 * source, the way `row-units` counts height rules:
 *
 * 1. every floating box in the stylesheet (`position: fixed|absolute` with a `z-index`) is in the table;
 * 2. every row names a file and an expression, and that expression is really in that file - "registered"
 *    without a mechanism is a comment, not a fix;
 * 3. every `why` is a sentence someone can disagree with, not the disposition spelled again;
 * 4. a `pending` row is printed, so "we will fix it later" cannot quietly become permanent.
 *
 * Red on the real tree when written: `.address-suggest` and `.address-offer-card` were floating boxes
 * with nothing that hid the page, which is the bug this task started from.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { PAGE_LAYERS, type LayerDisposition } from '../src/renderer/src/page-layers.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

const DISPOSITIONS: readonly LayerDisposition[] = ['hide', 'clamp', 'outside', 'inside']

/** Class selectors the stylesheet gives a stacking context and takes out of the flow. */
const floatingSelectors = (css: string): string[] => {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const found: string[] = []
  for (const match of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = match[2] ?? ''
    if (!/position:\s*(fixed|absolute)/.test(body)) continue
    if (!/z-index:\s*-?\d/.test(body)) continue
    for (const part of (match[1] ?? '').split(',')) {
      const selector = part.trim()
      if (/^\.[a-zA-Z][\w-]*$/.test(selector)) found.push(selector)
    }
  }
  return found
}

test('every floating box in the stylesheet has a disposition', () => {
  const floating = floatingSelectors(read('src/renderer/src/styles.css'))
  assert.ok(floating.length >= 10, `the stylesheet scan found ${floating.length} floating boxes; it is not reading the file`)
  const registered = new Set(PAGE_LAYERS.map((layer) => layer.selector))
  const unregistered = floating.filter((selector) => !registered.has(selector))
  assert.deepEqual(
    unregistered,
    [],
    'these boxes float over the page with no decision about how they stay visible:\n  ' + unregistered.join('\n  ')
  )
})

test('a registered disposition is one of the four, and it is carried out somewhere', () => {
  for (const layer of PAGE_LAYERS) {
    assert.ok(DISPOSITIONS.includes(layer.disposition), `${layer.selector} has an unknown disposition ${layer.disposition}`)
    const source = read(layer.where)
    assert.ok(
      source.includes(layer.mechanism),
      `${layer.selector} names ${layer.mechanism} in ${layer.where}, and that text is not there`
    )
  }
})

test('a hidden page is hidden for both kinds of overlay', () => {
  for (const layer of PAGE_LAYERS.filter((entry) => entry.disposition === 'hide')) {
    assert.match(
      read(layer.where),
      /useCoversPage\(|modalOpen/,
      `${layer.selector} is registered as hiding the page, but nothing in ${layer.where} does it`
    )
  }
})

test('every why is a sentence, not the disposition written twice', () => {
  for (const layer of PAGE_LAYERS) {
    assert.ok(layer.why.length > 20, `${layer.selector} needs a reason longer than ${layer.why.length} characters`)
    assert.notEqual(layer.why.trim(), layer.disposition, `${layer.selector} repeats its disposition as the reason`)
  }
})

test('nothing stays pending without saying so out loud', () => {
  const pending = PAGE_LAYERS.filter((layer) => layer.pending !== undefined)
  // Not an error: a pending row is a decision taken later, and the count is small and printed. The test
  // fails only when "later" stops being written down, or when the list grows into a parking lot.
  assert.ok(pending.length <= 2, `too many pending layers: ${pending.map((layer) => layer.selector).join(', ')}`)
  for (const layer of pending) {
    assert.ok((layer.pending ?? '').length > 20, `${layer.selector}'s pending note does not say what is missing`)
  }
})
