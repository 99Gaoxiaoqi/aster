/**
 * @kind regression
 *
 * What a stop reports, and what it does not.
 *
 * `stopWithin` answers three things and the panel shows one of them in red. A clean stop is not a problem to
 * report: the run ended because somebody pressed Stop, and the card says so from the recorded reason. Writing
 * "Stopped." into `error` was how the panel's head came to read "needs attention" about a run the person chose
 * to end - the value was true and the field was the wrong place for it.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { describeStop, stopRuntimeError, stopWithin } from '../src/agent/stop-timeout.js'

test('a clean stop reports nothing in the error field, whatever sentence the stop itself carries', () => {
  const outcome = { status: 'stopped' as const, waitedMs: 0 }
  assert.equal(stopRuntimeError(outcome), undefined)
  // The sentence still exists for the caller that asks for it - the UI's stop text is not the error field.
  assert.equal(describeStop(outcome), 'Stopped.')
})

test('nothing-to-stop is not an error either: it means the run was already over', () => {
  assert.equal(stopRuntimeError({ status: 'nothing-to-stop', waitedMs: 0 }), undefined)
})

test('a stop that could not finish its work is the one outcome that is an error, and it names the call', () => {
  const error = stopRuntimeError({ status: 'gave-up', waitedMs: 2_010, pending: ['screenshot_tab'] })
  assert.ok(error !== undefined, 'a call is still running and that has to be visible')
  assert.match(error, /still running after 2010 ms/)
  assert.match(error, /screenshot_tab/)
})

test('the budget is honoured: a call that never settles comes back as gave-up, naming it', async () => {
  const outcome = await stopWithin([{ name: 'mcp:playwright/navigate', work: new Promise(() => undefined) }], 20)
  assert.equal(outcome.status, 'gave-up')
  assert.deepEqual(outcome.status === 'gave-up' ? outcome.pending : [], ['mcp:playwright/navigate'])
})
