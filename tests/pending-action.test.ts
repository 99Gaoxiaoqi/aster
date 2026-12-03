import assert from 'node:assert/strict'
import test from 'node:test'

import { createPressGate } from '../src/renderer/src/press-gate.js'

/**
 * @kind behavior
 *
 * A double-click on a save or send button that awaits work used to run the work twice: the disabled
 * state is drawn on the next render, and the second press can arrive before it. The gate is what the
 * handler consults synchronously, so the second press is refused before any effect runs.
 */

test('the first press is taken and every press before release is refused', () => {
  const gate = createPressGate()
  assert.equal(gate.take(), true)
  assert.equal(gate.take(), false)
  assert.equal(gate.take(), false)
})

test('after the work settles, the button accepts the next press', () => {
  const gate = createPressGate()
  gate.take()
  gate.release()
  assert.equal(gate.take(), true)
})
