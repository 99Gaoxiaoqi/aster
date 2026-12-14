/**
 * @kind detection
 *
 * `bindTab` attaches two `did-stop-loading` listeners per call, and a page is supposed to be bound once.
 * A real 42-minute window reported 11 on one page (11 = 2x5 + 1), so something bound five times; no test
 * has reproduced it. This trap is the instrument that will name the caller next time.
 *
 * Four things have to hold, and each one can fail on its own:
 *
 *   1. the first bind is allowed and the second is refused - otherwise the guard does not guard;
 *   2. the refusal carries a stack whose first frame is the *caller* - otherwise the log says "somewhere
 *      in bind-once.ts", which is the one place we already know about;
 *   3. two different pages do not share a bind - otherwise the guard would silently drop every tab after
 *      the first, which is worse than the leak it fixes;
 *   4. the "already had listeners" warning survives - it is the observation that catches a *dependency*
 *      adding listeners, which the guard cannot see.
 *
 * What this cannot show: that the count on a live page is 2 instead of 11. That needs a window, and a
 * window is a separate card - the arithmetic here is not a measurement.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createBindTabGuard, type ListenerHost } from '../src/main/bind-once.js'

/** A page with no listeners yet; `count` is what the guard will read. */
const page = (count = 0): ListenerHost => ({ listenerCount: () => count })

/** Captures what the guard logs, so a test can assert on the sentence rather than on the console. */
const captureWarn = (): { lines: string[]; restore: () => void } => {
  const lines: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => {
    lines.push(args.map((arg) => String(arg)).join(' '))
  }
  return { lines, restore: () => { console.warn = original } }
}

test('B1: the first bind is allowed, the second is refused', () => {
  const guard = createBindTabGuard()
  const tab = page()
  const log = captureWarn()
  try {
    assert.equal(guard(1, tab), true)
    assert.equal(guard(1, tab), false)
  } finally {
    log.restore()
  }
})

test('B2: a refused bind names the caller, not this module', () => {
  const guard = createBindTabGuard()
  const tab = page()
  const log = captureWarn()
  try {
    guard(1, tab)
    guard(1, tab)
  } finally {
    log.restore()
  }

  const refusal = log.lines.find((line) => line.includes('bound twice'))
  assert.ok(refusal !== undefined, `the refusal must be logged, got: ${JSON.stringify(log.lines)}`)
  // The frame that matters: whoever called the guard, so the log points at the path that handed us an
  // existing view. `bind-once.ts` appearing first would mean the capture dropped the wrong frame.
  const frames = refusal.split('\n').filter((line) => line.includes('at '))
  assert.ok(frames.length > 0, 'the refusal must carry a stack')
  assert.match(frames[0], /bind-once\.test\./, `first frame must be the caller, got: ${frames[0]}`)
  assert.doesNotMatch(frames[0], /bind-once\.ts/, 'the trap must not name itself as the caller')
})

test('B3: two different pages each get their own first bind', () => {
  const guard = createBindTabGuard()
  const log = captureWarn()
  try {
    assert.equal(guard(1, page()), true)
    assert.equal(guard(2, page()), true, 'a second page must not be refused')
  } finally {
    log.restore()
  }
})

test('B4: a page that already had listeners still gets the count warning', () => {
  const guard = createBindTabGuard()
  const log = captureWarn()
  try {
    assert.equal(guard(7, page(3)), true, 'a first bind is still allowed')
  } finally {
    log.restore()
  }

  // This is the observation the guard cannot replace: it fires for listeners a dependency added, on a
  // page bound for the first time.
  assert.equal(log.lines.length, 1, `expected exactly one warning, got: ${JSON.stringify(log.lines)}`)
  assert.match(log.lines[0], /tab 7 is being bound onto a page with 3 did-stop-loading listeners/)
})
