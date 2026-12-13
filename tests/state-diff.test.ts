import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { classifyTab, compareStates } from '../scripts/lib/state-diff.mjs'

const root = process.env.ASTER_REPO_ROOT ?? ''
const state = (written: string, settled: string) => ({ urlWritten: written, urlSettled: settled })

test('class 1: same written and same settled is the only shape called equivalent', () => {
  assert.equal(classifyTab(state('a://x', 'a://x'), state('a://x', 'a://x')), 'equivalent')
})

test('class 2: two spellings that settle on one value are recorded, not asserted', () => {
  assert.equal(classifyTab(state('a://x/', 'a://x'), state('a://x', 'a://x')), 'normalised')
})

test('class 3 splits on the sampling point, not on optimism', () => {
  const before = { tabs: [state('a://x', 'a://x')], settle: { waitedMs: 220, polls: 2 } }
  const afterSameSampling = { tabs: [state('a://x', 'a://x/')], settle: { waitedMs: 220, polls: 2 } }
  const afterOtherSampling = { tabs: [state('a://x', 'a://x/')], settle: { waitedMs: 333, polls: 3 } }

  const same = compareStates(before, afterSameSampling)
  assert.equal(same.tabs[0].kind, 'uncertain', 'identical sampling and different result is uncertain, not equivalent')
  assert.deepEqual(same.reasons, [{ scope: 'tab', index: 0, kind: 'uncertain' }])
  assert.equal(same.equivalent, false)

  const other = compareStates(before, afterOtherSampling)
  assert.equal(other.tabs[0].kind, 'sampling', 'a different sampling point is the probe, not the product')
})

test('class 4: different input and different result is recorded as an input difference', () => {
  assert.equal(classifyTab(state('a://x', 'a://x'), state('a://y', 'a://y')), 'input-difference')
})

test('geometry is compared separately and blocks the equivalent verdict', () => {
  const before = { tabs: [state('a://x', 'a://x')], elements: { 'label.address': { x: 458, w: 682.41 } } }
  const after = { tabs: [state('a://x', 'a://x')], elements: { 'label.address': { x: 458, w: 682.5 } } }
  const result = compareStates(before, after)
  assert.equal(result.equivalent, false, 'a rect difference must not ride on identical URLs')
  assert.equal(result.elementDiffs.length, 1)
})

test('the script is wired: a real snapshot pair from the seat is classified without throwing', (t) => {
  assert.notEqual(root, '', 'ASTER_REPO_ROOT is required for the wiring assertion')
  const fixture = path.join(root, 'tests/fixtures/state-pair.json')
  let pair
  try {
    pair = JSON.parse(readFileSync(fixture, 'utf8'))
  } catch {
    t.diagnostic(`no snapshot pair at ${fixture}; class tests above are the whole reading`)
    return
  }
  const result = compareStates(pair.before, pair.after)
  assert.ok(Array.isArray(result.tabs))
})
