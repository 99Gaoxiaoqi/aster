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
  const leavingRef = useRef(false)

  // The stylesheet's reduced-motion override finishes the exit in ~1ms, so the fallback must not
  // wait out the full duration before cleaning up - it would delay the unmount for nothing.
  const fallbackMs = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 16 : exitMs

  // A surface that changes identity while leaving (a right-click re-aims the one shared menu) is a
  // new open, not the tail of the old one: cancel the exit and keep the element.
  useEffect(() => {
    leavingRef.current = false
    setLeaving(false)
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [resetKey])

  const requestExit = useCallback((): void => {
    // The guard is read outside the updater: React may replay an updater (StrictMode, concurrent
    // renders), and a timer created inside one would multiply. A ref read is idempotent instead.
    if (leavingRef.current) return
    leavingRef.current = true
    setLeaving(true)
    timer.current = window.setTimeout(close, fallbackMs + 50)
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

/**
 * The same exit for a surface whose visibility is owned elsewhere: a store flag, a parent's props, an
 * async answer from main. The owner says "closed"; this keeps the element mounted until its fade has
 * finished, then reports it gone.
 *
 * It exists because those surfaces cannot call `requestExit` themselves on every path - the flag can be
 * cleared by a keybinding, a tab switch or an event - and a component that unmounts the moment the flag
 * flips has no chance to animate. Every change to `open` is the exit request; `close` runs after the
 * fade so the owner's state and this component's `mounted` agree again.
 */
export function useExitWhenClosed<T extends HTMLElement>(
  open: boolean,
  close: () => void,
  exitMs: number,
): {
  mounted: boolean
  leaving: boolean
  requestExit: () => void
  onAnimationEnd: (event: AnimationEvent<T>) => void
} {
  const [exited, setExited] = useState(!open)
  const { leaving, requestExit, onAnimationEnd } = useExitPresence<T>(
    () => {
      setExited(true)
      close()
    },
    exitMs,
    open ? 'open' : 'closed',
  )

  // A surface that opens again before its exit finished is a new visit: drop the leave and keep it.
  useEffect(() => {
    if (open) setExited(false)
  }, [open])

  useEffect(() => {
    if (!open && !exited) requestExit()
  }, [open, exited, requestExit])

  return {
    mounted: open || !exited,
    // `open` may still be true for a tick after the exit ended (an async owner clears it later):
    // keeping `leaving` on through that tick holds the ghost invisible and inert instead of flashing
    // it back. A reopen mid-exit resets `leaving` via the key above, so this cannot stick.
    leaving: leaving || (exited && open),
    requestExit,
    onAnimationEnd,
  }
}
