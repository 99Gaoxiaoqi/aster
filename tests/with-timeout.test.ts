/**
 * @kind regression
 *
 * The fourth time this shape showed up: a wait with no end, and an interface that cannot tell it from
 * work in progress. The offer writer's card said "writing" for as long as the gateway took to give up
 * (90s+ in the round that found it), with a disabled button and nothing to press.
 *
 * So the deadline is a value here, not a branch buried in the writer: it must reject on its own, say
 * how long it waited, and leave nothing behind when the answer arrives first. The injected durations
 * are milliseconds, which is the whole point - a test that waited out the real 60s would be deleted.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { TimeoutError, withTimeout } from '../src/agent/with-timeout.js'

const never = <T>(): Promise<T> => new Promise<T>(() => undefined)

test('a wait that never ends is rejected, with the time it waited', async () => {
  const started = Date.now()
  await assert.rejects(
    withTimeout(never(), 10, 'The writer did not answer within 0.01s.'),
    (error: unknown) => {
      assert.ok(error instanceof TimeoutError, 'the caller has to be able to tell a deadline from a failure')
      assert.equal(error.milliseconds, 10)
      assert.match(error.message, /did not answer/, 'the message is the sentence the log carries')
      return true
    }
  )
  assert.ok(Date.now() - started < 5_000, 'the deadline, not the provider, ends the wait')
})

test('the deadline hands the request back so it stops paying for tokens', async () => {
  let aborted = 0
  await assert.rejects(withTimeout(never(), 5, 'too slow', () => (aborted += 1)), TimeoutError)
  assert.equal(aborted, 1, 'exactly once: an abort per deadline, not one per tick')
})

test('an answer that arrives first wins, and takes its timer with it', async () => {
  let aborted = 0
  assert.equal(await withTimeout(Promise.resolve('written'), 5, 'too slow', () => (aborted += 1)), 'written')
  // The deadline would have fired by now if the timer had been left running.
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(aborted, 0)
})

test('a failure inside the wait is the same failure out, not a deadline', async () => {
  await assert.rejects(withTimeout(Promise.reject(new Error('503 No available accounts')), 5_000, 'too slow'), {
    name: 'Error',
    message: '503 No available accounts'
  })
})
