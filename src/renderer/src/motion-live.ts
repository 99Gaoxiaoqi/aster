import { useEffect, useState } from 'react'

/**
 * True one frame after a surface first painted.
 *
 * Entrances explain "something was added". A list that mounts with its container is not adding
 * anything: a restored transcript, a settings page with forty rows, or a pinned strip that already
 * had its pins all appear because the surface appeared, and animating each row says the opposite -
 * "all of this just happened". CSS alone cannot tell the two apart: an animation rule that starts
 * matching when an ancestor gains a class replays on every row already in the DOM.
 *
 * The pair that does tell them apart is a transition plus `@starting-style`, scoped to `.motion-live`:
 * starting style applies only as an element is inserted, so rows that were present when the class
 * landed do not move, while a row added afterwards does. This hook supplies the class one frame after
 * the first paint, and the stylesheet carries the transition and the starting style.
 */
export const useMotionLive = (): boolean => {
  const [live, setLive] = useState(false)
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setLive(true))
    return () => window.cancelAnimationFrame(frame)
  }, [])
  return live
}
