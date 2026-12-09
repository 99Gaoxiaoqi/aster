/**
 * The two-frame reveal used by page-replacing surfaces.
 *
 * A `requestAnimationFrame` callback runs before its frame paints, so one callback after mount can
 * still hide the native page before the surface reaches the screen. The second callback follows a
 * frame that already carried the surface. A timer covers the other case: Chromium does not promise
 * rAF in a hidden, minimised or occluded window, and a screen that waits for a frame that never
 * arrives would leave the page covering it forever.
 */

export const SCREEN_READY_FALLBACK_MS = 100

export type ScreenReadyClock = {
  requestAnimationFrame: (callback: FrameRequestCallback) => number
  cancelAnimationFrame: (handle: number) => void
  setTimeout: (callback: () => void, delay: number) => number
  clearTimeout: (handle: number) => void
}

/**
 * Calls `ready` after the surface has had a painted frame, or after the fallback delay when frames
 * are not being delivered. Returns a cancel function that neither calls `ready` nor leaves a timer.
 */
export function whenScreenPainted(clock: ScreenReadyClock, ready: () => void): () => void {
  let active = true
  let first = 0
  let second = 0
  let fallback = 0

  const stop = (): void => {
    active = false
    clock.cancelAnimationFrame(first)
    clock.cancelAnimationFrame(second)
    clock.clearTimeout(fallback)
  }
  const settle = (): void => {
    if (!active) return
    stop()
    ready()
  }

  fallback = clock.setTimeout(settle, SCREEN_READY_FALLBACK_MS)
  first = clock.requestAnimationFrame(() => {
    second = clock.requestAnimationFrame(settle)
  })
  return stop
}
