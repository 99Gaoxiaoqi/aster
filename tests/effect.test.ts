/**
 * @kind regression
 *
 * The judge that decides what an action did. Each test names the line whose change makes it red, because a
 * judgement about "did the page react" is exactly the kind of rule that can be refactored into always
 * saying `changed` without any test noticing.
 *
 * Covers: C8 · C9 · C10 · C12 · C21 · C25 of the interaction design (#64 v4 §5).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  judgeEffect,
  describeEffect,
  type NetworkEntryLike,
  type NetworkSource,
  type EffectSignals
} from '../src/main/interaction/effect.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

const entry = (over: Partial<NetworkEntryLike> & { requestId: string }): NetworkEntryLike => ({
  method: 'GET',
  url: `https://example.test/${over.requestId}`,
  ts: 1,
  ...over
})

const source = (
  entries: readonly NetworkEntryLike[],
  over: { available?: boolean; reason?: string; cursor?: number } = {}
): NetworkSource => ({
  available: over.available ?? true,
  ...(over.reason === undefined ? {} : { reason: over.reason }),
  cursor: over.cursor ?? entries.length,
  entriesAfter: () => entries
})

const signals = (over: Partial<EffectSignals> = {}): EffectSignals => ({
  navigated: false,
  domMutations: 0,
  quiet: true,
  network: source([]),
  since: 0,
  ...over
})

// C8: `none` and `changed` must be distinguishable. Injection: drop `domMutations > 0` from the `moved`
// expression => a page that reacted reports `none`.
test('C8: a quiet window with no DOM change is none; with one it is changed', (t) => {
  const still = judgeEffect(signals({ domMutations: 0 })).effect
  const mutated = judgeEffect(signals({ domMutations: 3 })).effect
  // Scroll alone is a change too: a "load more" button that only scrolls has still done something.
  const scrolled = judgeEffect(signals({ scrollChanged: true })).effect
  // Printed for scripts/inject-check.mjs: how many of the three verdicts came out the way the rule
  // says. A 2 below is the injection talking, not a page that did nothing.
  const correct = [still === 'none', mutated === 'changed', scrolled === 'changed'].filter(Boolean).length
  t.diagnostic(`C8-effect: correct=${correct} of 3`)

  assert.equal(still, 'none')
  assert.equal(mutated, 'changed')
  assert.equal(scrolled, 'changed')
})

// C9: a window that ended while the page was still moving is not `none`, and carries `settled: false`.
// Injection: delete the `!signals.quiet` branch => both cases below report `none`.
test('C9: a window that ended before quiet is settled:false, never none', (t) => {
  const moving = judgeEffect(signals({ quiet: false, domMutations: 0 }))
  // Printed for scripts/inject-check.mjs: 1 only while an unsettled window is named `unknown` *and*
  // marked unsettled. The injection removes the branch, and this window falls through to `none`.
  const named = moving.effect === 'unknown' && moving.settled === false ? 1 : 0
  t.diagnostic(`C9-effect: unknown-when-unsettled=${named}`)

  assert.equal(moving.effect, 'unknown')
  assert.equal(moving.settled, false)

  const busyButReacted = judgeEffect(signals({ quiet: false, domMutations: 4 }))
  assert.equal(busyButReacted.effect, 'changed')
  assert.equal(busyButReacted.settled, false)

  const dueToRequest = judgeEffect(
    signals({ quiet: true, network: source([entry({ requestId: 'r1', method: 'POST' })]) })
  )
  assert.equal(dueToRequest.settled, false, 'an in-flight request means the window did not really settle')
  assert.equal(dueToRequest.pendingRequests, 1)
})

// C10: pending counts what the collector saw that has not finished - fetch/XHR included.
// Injection: filter `started` to `resourceType === 'Document'` before counting => the fetch below counts 0.
test('C10: a fetch still in flight counts as pending, and a finished one does not', (t) => {
  const inFlight = judgeEffect(
    signals({
      network: source([
        entry({ requestId: 'doc', resourceType: 'Document', status: 200 }),
        entry({ requestId: 'fetch', resourceType: 'Fetch', method: 'POST' })
      ])
    })
  )
  assert.equal(inFlight.pendingRequests, 1)

  const finished = judgeEffect(
    signals({
      network: source([
        entry({ requestId: 'fetch', resourceType: 'Fetch', method: 'POST', status: 201 }),
        entry({ requestId: 'boom', resourceType: 'XHR', failed: { errorText: 'net::ERR_FAILED' } })
      ])
    })
  )
  // Printed for scripts/inject-check.mjs *before* the assertion it describes: when the injection
  // counts the failed request as still in flight, that assertion throws and a diagnostic placed
  // after it would never run - which reads as "the diagnostic moved" rather than "the count moved".
  t.diagnostic(`C10-effect: finished-pending=${finished.pendingRequests}`)
  assert.equal(finished.pendingRequests, 0, 'a failed request has finished, like a completed one')
})

// C12: requests this action caused are listed when they are not idempotent.
// Injection: drop the `!IDEMPOTENT.has(...)` filter => the GET below appears in the list.
test('C12: non-GET requests are listed after the action; GETs are not', (t) => {
  const verdict = judgeEffect(
    signals({
      network: source([
        entry({ requestId: 'a', method: 'GET', status: 200 }),
        entry({ requestId: 'b', method: 'post', status: 200 }),
        entry({ requestId: 'c', method: 'OPTIONS', status: 204 })
      ])
    })
  )
  assert.ok(verdict.requestsAfter.available)
  // Printed for scripts/inject-check.mjs: one POST among three requests; the GET and the OPTIONS
  // are not the action.
  const listed = verdict.requestsAfter.available ? verdict.requestsAfter.entries.length : 0
  t.diagnostic(`C12-effect: listed=${listed}`)
  assert.deepEqual(
    verdict.requestsAfter.available ? verdict.requestsAfter.entries.map((one) => one.method) : [],
    ['POST']
  )
})

// C21: an unavailable collector must not look like "this action sent nothing".
// Injection: return `{ available: true, entries: [] }` when the source is unavailable => both answers
// below report `available: true`, and the caller would print "0 requests" instead of "I cannot see".
//
// Two cases, one test: the same injection reddens both, and two tests would print `not ok` twice for a
// single criterion - which reads as two checks. The number below is how many of the two still say
// "unavailable", so the reading is 2 -> 0 rather than a flag about whichever test ran first.
test('C21: an unavailable collector is reported as unavailable, with its reason or a sentence of its own', (t) => {
  const failed = judgeEffect(
    signals({ network: source([], { available: false, reason: 'debugger attach failed' }) })
  )
  const silent = judgeEffect(signals({ network: source([], { available: false }) }))
  const reported = (failed.requestsAfter.available ? 0 : 1) + (silent.requestsAfter.available ? 0 : 1)
  // Printed before the assertions so a red run still carries the row inject-check reads.
  t.diagnostic(`C21-effect: unavailableReported=${reported}`)

  assert.equal(failed.requestsAfter.available, false)
  assert.equal(
    failed.requestsAfter.available ? '' : failed.requestsAfter.reason,
    'debugger attach failed'
  )
  assert.equal(failed.pendingRequests, 0, 'nothing is claimed about requests when nothing is watched')
  assert.match(describeEffect(failed), /nothing changed|Observe again|reacted/)

  // A missing reason still answers with a sentence rather than an empty field.
  assert.equal(silent.requestsAfter.available, false)
  assert.ok(
    (silent.requestsAfter.available ? '' : silent.requestsAfter.reason).length > 0,
    'the reason must survive as text'
  )
})

// C25: the request view may not come from a second webRequest listener.
// Injection: add `webContents.session.webRequest.onCompleted(...)` anywhere in the file => red.
// The check looks for property access, not for the word: the doc comment above names `webRequest` to
// explain why this module avoids it, and a rule that forbids its own explanation teaches the next reader
// nothing.
test('C25: effect.ts registers no webRequest listener and imports no electron', () => {
  const sourceText = readFileSync(path.join(ROOT, 'src/main/interaction/effect.ts'), 'utf8')
  assert.equal(
    /\.webRequest\b/.test(sourceText),
    false,
    'a second listener would silently replace installAdblock'
  )
  assert.equal(/from 'electron'/.test(sourceText), false, 'the judge must not need an Electron runtime')
})

test('navigated wins over every other signal, because the old document cannot be read afterwards', () => {
  const verdict = judgeEffect(
    signals({ navigated: true, quiet: false, domMutations: 9, network: source([entry({ requestId: 'x' })]) })
  )
  assert.equal(verdict.effect, 'navigated')
  assert.equal(verdict.settled, undefined, 'a navigation is a conclusion, not an unfinished window')
})

test('every verdict carries a sentence with a next step', () => {
  const cases = [
    judgeEffect(signals({ navigated: true })),
    judgeEffect(signals({ domMutations: 1 })),
    judgeEffect(signals({ domMutations: 0 })),
    judgeEffect(signals({ quiet: false })),
    judgeEffect(signals({ quiet: false, domMutations: 1 }))
  ]
  for (const verdict of cases) {
    const text = describeEffect(verdict)
    assert.ok(text.length > 20, `a verdict without advice is the one a model acts on twice: ${verdict.effect}`)
  }
})
