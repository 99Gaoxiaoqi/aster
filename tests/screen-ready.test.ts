import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SCREEN_READY_FALLBACK_MS,
  whenScreenPainted,
  type ScreenReadyClock
} from '../src/renderer/src/screen-ready.js'

class FakeClock implements ScreenReadyClock {
  private nextHandle = 1
  readonly frames = new Map<number, FrameRequestCallback>()
  readonly timers = new Map<number, { callback: () => void; delay: number }>()

  requestAnimationFrame(callback: FrameRequestCallback): number {
    const handle = this.nextHandle++
    this.frames.set(handle, callback)
    return handle
  }

  cancelAnimationFrame(handle: number): void {
    this.frames.delete(handle)
  }

  setTimeout(callback: () => void, delay: number): number {
    const handle = this.nextHandle++
    this.timers.set(handle, { callback, delay })
    return handle
  }

  clearTimeout(handle: number): void {
    this.timers.delete(handle)
  }

  frame(): void {
    const pending = [...this.frames.values()]
    this.frames.clear()
    for (const callback of pending) callback(0)
  }

  timer(): void {
    const pending = [...this.timers.values()]
    this.timers.clear()
    for (const { callback } of pending) callback()
  }
}

test('the surface is ready after two painted frames', () => {
  const clock = new FakeClock()
  let ready = 0
  whenScreenPainted(clock, () => (ready += 1))

  assert.equal(ready, 0)
  clock.frame()
  assert.equal(ready, 0, 'one frame can still run before that frame has painted')
  clock.frame()
  assert.equal(ready, 1)
  assert.equal(clock.timers.size, 0, 'the fallback is cancelled once the frames win')
})

test('the fallback still reveals the surface when frames never arrive', () => {
  const clock = new FakeClock()
  let ready = 0
  whenScreenPainted(clock, () => (ready += 1))

  const [delay] = [...clock.timers.values()].map((timer) => timer.delay)
  assert.equal(delay, SCREEN_READY_FALLBACK_MS)
  clock.timer()
  assert.equal(ready, 1, 'a hidden or minimised window must not leave the page covering the screen')

  clock.frame()
  clock.frame()
  assert.equal(ready, 1, 'a late frame must not fire the reveal twice')
})

test('cancelling stops both paths', () => {
  const clock = new FakeClock()
  let ready = 0
  const cancel = whenScreenPainted(clock, () => (ready += 1))

  cancel()
  clock.timer()
  clock.frame()
  clock.frame()
  assert.equal(ready, 0)
  assert.equal(clock.frames.size, 0)
  assert.equal(clock.timers.size, 0)
})
