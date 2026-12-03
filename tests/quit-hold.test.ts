import assert from 'node:assert/strict'
import test from 'node:test'

import { QUIT_HOLD_MS, QuitHold } from '../src/main/quit-hold.js'

/**
 * @kind behavior
 *
 * The warning has exactly two jobs: it must not quit on the first press, and it must quit when the key
 * was really held. A fake clock makes both observable without sleeping for a second in the suite.
 */

const harness = () => {
  let now = 0
  const timers: Array<{ at: number; run: () => void }> = []
  let quits = 0
  const warnings: boolean[] = []
  const hold = new QuitHold({
    warn: (shown) => warnings.push(shown),
    quit: () => {
      quits += 1
    },
    setTimer: (run, ms) => {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return timer
    },
    clearTimer: (timer) => {
      const index = timers.indexOf(timer as { at: number; run: () => void })
      if (index >= 0) timers.splice(index, 1)
    }
  })
  const advance = (ms: number): void => {
    now += ms
    for (const timer of [...timers]) {
      if (timer.at <= now) {
        timers.splice(timers.indexOf(timer), 1)
        timer.run()
      }
    }
  }
  return { hold, advance, warnings, quits: () => quits }
}

test('a press alone warns and does not quit', () => {
  const { hold, quits, warnings } = harness()
  hold.press()
  assert.equal(quits(), 0)
  assert.deepEqual(warnings, [true])
  assert.equal(hold.holding, true)
})

test('holding for the full second quits once', () => {
  const { hold, advance, quits } = harness()
  hold.press()
  advance(QUIT_HOLD_MS)
  assert.equal(quits(), 1)
  assert.equal(hold.holding, false)
})

test('letting go early cancels, and a later hold still works', () => {
  const { hold, advance, quits, warnings } = harness()
  hold.press()
  advance(400)
  hold.release()
  advance(5000)
  assert.equal(quits(), 0)
  assert.equal(warnings.at(-1), false)
  hold.press()
  advance(QUIT_HOLD_MS)
  assert.equal(quits(), 1)
})

test('key repeat does not restart the clock', () => {
  const { hold, advance, quits } = harness()
  hold.press()
  advance(700)
  hold.press()
  advance(300)
  assert.equal(quits(), 1)
})
