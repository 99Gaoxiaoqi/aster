/**
 * Self-test for state-diff.mjs, runnable with plain node: `node scripts/state-diff.selftest.mjs`.
 *
 * It exists because the four classes are the whole point of the script, and a class nobody has seen produced is
 * just a name. Each case below is one class, including the one that must never be called equivalent.
 */
import assert from 'node:assert/strict'

import { classifyTab, compareStates } from './state-diff.mts'

const state = (written, settled) => ({ urlWritten: written, urlSettled: settled })

let checked = 0
const ok = (label) => {
  checked += 1
  console.log(`ok ${checked} - ${label}`)
}

// 1: same written, same settled - the ONLY shape allowed to be called equivalent.
assert.equal(classifyTab(state('a://x', 'a://x'), state('a://x', 'a://x')), 'equivalent')
ok('class 1 equivalent')

// 2: two spellings that settle on one value - recorded, never asserted.
assert.equal(classifyTab(state('a://x/', 'a://x'), state('a://x', 'a://x')), 'normalised')
ok('class 2 normalised')

// 3: same written, different settled - split by the sampling point.
const before = { tabs: [state('a://x', 'a://x')], settle: { waitedMs: 220, polls: 2 } }
const sameSampling = compareStates(before, { tabs: [state('a://x', 'a://x/')], settle: { waitedMs: 220, polls: 2 } })
assert.equal(sameSampling.tabs[0].kind, 'uncertain')
assert.deepEqual(sameSampling.reasons, [{ scope: 'tab', index: 0, kind: 'uncertain' }])
assert.equal(sameSampling.equivalent, false)
ok('class 3b uncertain is reported, never called equivalent')

const otherSampling = compareStates(before, { tabs: [state('a://x', 'a://x/')], settle: { waitedMs: 333, polls: 3 } })
assert.equal(otherSampling.tabs[0].kind, 'sampling')
ok('class 3a sampling point differs')

// 4: different written, different settled.
assert.equal(classifyTab(state('a://x', 'a://x'), state('a://y', 'a://y')), 'input-difference')
ok('class 4 input difference')

// Geometry rides separately and blocks the equivalent verdict on its own.
const geom = compareStates(
  { tabs: [state('a://x', 'a://x')], elements: { 'label.address': { x: 458, w: 682.41 } } },
  { tabs: [state('a://x', 'a://x')], elements: { 'label.address': { x: 458, w: 682.5 } } }
)
assert.equal(geom.equivalent, false)
assert.equal(geom.elementDiffs.length, 1)
ok('geometry blocks equivalence without touching the URL class')

console.log(`# pass ${checked}`)
