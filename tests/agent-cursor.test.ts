/**
 * @kind regression
 *
 * The agent's pointer, from the CDP command to the point on screen. A wrong reading here draws the
 * arrow somewhere the agent is not, which is worse than drawing nothing: it says the click will land
 * where it visibly does not.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AGENT_CURSOR,
  easeInOut,
  glideAt,
  glideMs,
  pointOf,
  pointerOnCursor
} from '../src/shared/agent-cursor'

test('only a mouse command with finite coordinates is a point', () => {
  assert.deepEqual(pointOf('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 20 }), { x: 10, y: 20, press: false })
  assert.deepEqual(pointOf('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 2 }), { x: 1, y: 2, press: true })
  assert.deepEqual(pointOf('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 3, y: 4 }), { x: 3, y: 4, press: false })
  assert.equal(pointOf('Input.insertText', { text: 'x' }), null)
  assert.equal(pointOf('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1, y: 2 }), null)
  assert.equal(pointOf('Input.dispatchMouseEvent', { type: 'mouseMoved', x: '10', y: 2 }), null)
  assert.equal(pointOf('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Number.NaN, y: 2 }), null)
})

test('a glide is bounded, quicker for short distances, and instant at zero', () => {
  assert.equal(glideMs(0), 0)
  assert.ok(glideMs(10) >= AGENT_CURSOR.glideMinMs)
  assert.ok(glideMs(5000) <= AGENT_CURSOR.glideMaxMs)
  assert.ok(glideMs(200) < glideMs(600))
})

test('easing starts and ends at rest and is monotonic in between', () => {
  assert.equal(easeInOut(0), 0)
  assert.equal(easeInOut(1), 1)
  let previous = -1
  for (let i = 0; i <= 20; i += 1) {
    const value = easeInOut(i / 20)
    assert.ok(value >= previous)
    previous = value
  }
})

test('the arc leaves and arrives on the two points, and bows only in the middle', () => {
  const from = { x: 0, y: 0 }
  const to = { x: 100, y: 0 }
  assert.deepEqual(glideAt(from, to, 0), { x: 0, y: 0 })
  const end = glideAt(from, to, 1)
  assert.ok(Math.abs(end.x - 100) < 0.001 && Math.abs(end.y) < 0.001)
  const middle = glideAt(from, to, 0.5)
  assert.notEqual(Math.round(middle.y * 10), 0, 'a mid-glide point bows off the straight line')
  assert.deepEqual(glideAt(from, from, 0.5), { x: 0, y: 0 }, 'a zero-length move has no arc')
})

test('the cursor is dismissed only when the user is on it', () => {
  assert.equal(pointerOnCursor({ x: 100, y: 100 }, { x: 110, y: 105 }), true)
  assert.equal(pointerOnCursor({ x: 100, y: 100 }, { x: 200, y: 100 }), false)
})
