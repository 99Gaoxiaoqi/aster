import { useCallback, useEffect, useRef, useState } from 'react'
import type { AnimationEvent } from 'react'

/**
 * The one way a layer leaves.
 *
 * Entrances explain "something was added"; exits explain "it went back where it came from". The
 * stylesheet carries the motion (`.leaving`, instant tier, accelerating, in place); this hook owns
 * the timing around it: mark leaving, wait for the animation to actually finish, then let the
 * component unmount. It is the toast's leave, generalized.
 *
 * Two safety nets keep a slow frame from flashing the layer back or stranding it:
 * - `forwards` fill + `pointer-events: none` on `.leaving` hold the ghost invisible and unclickable
 *   between the animation's last frame and the unmount.
 * - The fallback timer (one tick past the stylesheet's duration) unmounts even if `animationend`
 *   never fires - a surface hidden mid-exit (`display: none` on an ancestor) produces no event.
 *
 * Reduced motion needs no branch here: the stylesheet's global override turns the exit into a 1ms
 * animation, which still fires `animationend`, so the same path runs everywhere.
 */
export function useExitPresence<T extends HTMLElement>(
  close: () => void,
  exitMs: number,
  resetKey?: string | number,
): { leaving: boolean; requestExit: () => void; onAnimationEnd: (event: AnimationEvent<T>) => void } {
  const [leaving, setLeaving] = useState(false)
  const timer = useRef<number | null>(null)

  // The stylesheet's reduced-motion override finishes the exit in ~1ms, so the fallback must not
  // wait out the full duration before cleaning up - it would delay the unmount for nothing.
  const fallbackMs = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 16 : exitMs

  // A surface that changes identity while leaving (a right-click re-aims the one shared menu) is a
  // new open, not the tail of the old one: cancel the exit and keep the element.
  useEffect(() => {
    setLeaving(false)
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [resetKey])

  const requestExit = useCallback((): void => {
    setLeaving((current) => {
      if (current) return current
      timer.current = window.setTimeout(close, fallbackMs + 50)
      return true
    })
  }, [close, fallbackMs])

  const onAnimationEnd = useCallback(
    (event: AnimationEvent<T>): void => {
      // Child animations bubble; only the layer's own fade is the signal to unmount.
      if (leaving && event.target === event.currentTarget && event.animationName === 'motion-leave') {
        // The event arrived first: retire the fallback so close runs exactly once.
        if (timer.current !== null) {
          window.clearTimeout(timer.current)
          timer.current = null
        }
        close()
      }
    },
    [close, leaving],
  )

  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current) }, [])

  return { leaving, requestExit, onAnimationEnd }
}
