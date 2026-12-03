import assert from 'node:assert/strict'
import test from 'node:test'

import { UndoSnapshot, type UndoTimers } from '../src/main/undo-snapshot.js'

/**
 * @kind regression
 *
 * The cleared-list snapshot used to be a module variable that lived until the process exited. It is
 * now tied to the five-second undo toast: it expires, a failed undo restarts the clock so Retry works,
 * and a successful undo drops it immediately.
 */

const fakeTimers = (): UndoTimers & { advance: () => void; pending: number } => {
  let callback: (() => void) | null = null
  return {
    set: (next) => {
      callback = next
      return next
    },
    clear: () => {
      callback = null
    },
    advance: () => {
      const next = callback
      callback = null
      next?.()
    },
    get pending() {
      return callback === null ? 0 : 1
    }
  }
}

test('a snapshot expires with the toast', () => {
  const timers = fakeTimers()
  const snapshot = new UndoSnapshot<string>(5_000, timers)
  snapshot.keep(['a', 'b'])
  assert.deepEqual(snapshot.current, ['a', 'b'])
  timers.advance()
  assert.deepEqual(snapshot.current, [])
})

test('a failed undo re-arms the window instead of shortening it', () => {
  const timers = fakeTimers()
  const snapshot = new UndoSnapshot<string>(5_000, timers)
  snapshot.keep(['a'])
  // The first attempt failed while the snapshot still existed, so the caller re-arms it.
  snapshot.rearm()
  assert.deepEqual(snapshot.current, ['a'])
  assert.equal(timers.pending, 1, 're-arming left no timer')
  timers.advance()
  assert.deepEqual(snapshot.current, [])
})

test('a successful undo drops the copy immediately', () => {
  const timers = fakeTimers()
  const snapshot = new UndoSnapshot<string>(5_000, timers)
  snapshot.keep(['a'])
  snapshot.drop()
  assert.deepEqual(snapshot.current, [])
  assert.equal(timers.pending, 0, 'the timer is still holding the event loop')
})
