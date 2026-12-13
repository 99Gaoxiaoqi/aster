// The three cases the seat fed in, as permanent controls. Each one used to come back equivalent=true.
import assert from 'node:assert/strict'

import { compareStates } from './state-diff.mts'

let checked = 0
const ok = (label) => {
  checked += 1
  console.log(`ok ${checked} - ${label}`)
}

const empty = compareStates({}, {})
assert.equal(empty.equivalent, false, 'two empty snapshots compared nothing')
assert.equal(empty.empty, true)
assert.equal(empty.blocked.empty, true, 'the refusal must be visible outside the booleans')
assert.deepEqual(empty.blocked.tabs, [])
ok('F1 empty snapshots cannot be called equivalent')

const extraElement = compareStates(
  { tabs: [{ urlWritten: 'a://x', urlSettled: 'a://x' }], elements: { 'label.address': { x: 1 } } },
  {
    tabs: [{ urlWritten: 'a://x', urlSettled: 'a://x' }],
    elements: { 'label.address': { x: 1 }, 'suggest.listbox': { x: 424, w: 750.41 } }
  }
)
assert.ok(extraElement.elementDiffs.length > 0, 'an element only present after must show up as a difference')
assert.ok(
  extraElement.elementDiffs.some((entry) => entry.key.startsWith('suggest.listbox')),
  'the difference has to name the element that appeared, not just any leaf'
)
assert.equal(extraElement.equivalent, false)
ok('F2 an element added on the after side blocks equivalence')

const reordered = compareStates(
  { tabs: [{ urlWritten: 'a://x', urlSettled: 'a://x' }], settle: { waitedMs: 220, polls: 2 } },
  { tabs: [{ urlWritten: 'a://x', urlSettled: 'a://x/' }], settle: { polls: 2, waitedMs: 220 } }
)
assert.equal(
  reordered.tabs[0].kind,
  'uncertain',
  'same sampling point written with different key order is uncertainty, not a sampling artefact'
)
ok('F4 key order is not a different sampling point')

const oldSnapshot = compareStates(
  { tabs: [{ url: 'a://x' }] },
  { tabs: [{ url: 'a://x' }] }
)
assert.equal(
  oldSnapshot.tabs[0].kind,
  'settled-fallback',
  'a settled value filled in from url is not evidence that two runs agreed'
)
assert.equal(oldSnapshot.equivalent, false)
assert.deepEqual(
  oldSnapshot.mustReport,
  [0],
  'a refused pair has to be visible in mustReport, not only in equivalent'
)
ok('F3 old snapshot')

const normalised = compareStates(
  { tabs: [{ urlWritten: 'a://x/', urlSettled: 'a://x' }] },
  { tabs: [{ urlWritten: 'a://x', urlSettled: 'a://x' }] }
)
assert.equal(normalised.equivalent, false)
assert.deepEqual(normalised.reasons, [{ index: 0, kind: 'normalised' }])
ok('class 2 carries its reason')

console.log(`# pass ${checked}`)
