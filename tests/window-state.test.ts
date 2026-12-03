import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_WINDOW_STATE,
  parseWindowState,
  serializeWindowState
} from '../src/main/window-state.js'

/**
 * @kind behavior
 *
 * A maximized window that comes back merely large is a visible lie: its frame says normal, its controls
 * restore nothing. The flags are the contract, and the parser is the one place a hand-edited file cannot
 * produce a zero-sized window.
 */

test('a saved maximized window comes back maximized', () => {
  assert.deepEqual(parseWindowState({ width: 1000, height: 700, maximized: true }), {
    width: 1000,
    height: 700,
    maximized: true,
    fullscreen: false
  })
})

test('full screen is kept as its own fact, not folded into maximized', () => {
  assert.deepEqual(parseWindowState({ width: 1200, height: 800, fullscreen: true }), {
    width: 1200,
    height: 800,
    maximized: false,
    fullscreen: true
  })
})

test('a missing or unreadable file is the default window', () => {
  assert.deepEqual(parseWindowState(null), DEFAULT_WINDOW_STATE)
  assert.deepEqual(parseWindowState('maximized'), DEFAULT_WINDOW_STATE)
  assert.deepEqual(parseWindowState([1000, 700]), DEFAULT_WINDOW_STATE)
})

test('a nonsense size is bounded rather than obeyed', () => {
  const tiny = parseWindowState({ width: -20, height: 0, maximized: true })
  assert.ok(tiny.width >= 480)
  assert.ok(tiny.height >= 320)
  assert.equal(tiny.maximized, true)
  const huge = parseWindowState({ width: 1e9, height: Number.NaN })
  assert.ok(huge.width <= 16_384)
  assert.equal(huge.height, DEFAULT_WINDOW_STATE.height)
})

test('a half-written position is dropped, not kept as a window at the origin', () => {
  assert.deepEqual(parseWindowState({ width: 1000, height: 700, x: 40 }), {
    width: 1000,
    height: 700,
    maximized: false,
    fullscreen: false
  })
  assert.deepEqual(parseWindowState({ width: 1000, height: 700, x: 40, y: 50 }), {
    width: 1000,
    height: 700,
    x: 40,
    y: 50,
    maximized: false,
    fullscreen: false
  })
})

test('serialisation writes only the fields the file understands', () => {
  const written = serializeWindowState({
    width: 900,
    height: 600,
    x: 10,
    y: 20,
    maximized: true,
    fullscreen: false
  })
  assert.deepEqual(Object.keys(written).sort(), ['fullscreen', 'height', 'maximized', 'width', 'x', 'y'])
  assert.deepEqual(parseWindowState(written), written)
})
