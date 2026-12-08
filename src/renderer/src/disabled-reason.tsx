import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { DISABLED_HINT_MS } from './disabled-reason-model'
import { pageRect } from './page-rect'
import { placeTooltip, type TooltipPosition } from './tooltip-placement'

/**
 * Why a disabled control cannot be used, after two seconds of hovering it.
 *
 * A disabled button with no reason is indistinguishable from a broken one. The reason is carried as
 * `data-disabled-reason` on the control itself - so the element that is disabled is also the element
 * that explains itself - and one layer at the root draws the tip, instead of every control owning a
 * timer and a child element.
 *
 * Two seconds, not on arrival: a pointer crossing a toolbar on its way somewhere else must not open
 * a tooltip over the thing it is about to press. The position is chosen after the tip has been measured,
 * because "is there room below" is a question about the text's real height, not a guess.
 */
export function DisabledReasonLayer(): ReactElement | null {
  const [tip, setTip] = useState<{ text: string; anchor: DOMRect; element: Element } | null>(null)
  const [position, setPosition] = useState<TooltipPosition | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let timer = 0
    let anchor: Element | null = null

    const hide = (): void => {
      window.clearTimeout(timer)
      // A tip that fell back to the native title leaves it on the control; without this the browser's
      // own tooltip would keep arriving on every hover, with no two-second wait and no way to know why.
      anchor?.removeAttribute('title')
      anchor = null
      setTip(null)
      setPosition(null)
    }

    const over = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target.closest('[data-disabled-reason]') : null
      if (target === anchor) return
      window.clearTimeout(timer)
      anchor = target
      setTip(null)
      setPosition(null)
      if (target === null) return
      const text = target.getAttribute('data-disabled-reason') ?? ''
      if (text === '') return
      timer = window.setTimeout(() => {
        setTip({ text, anchor: target.getBoundingClientRect(), element: target })
      }, DISABLED_HINT_MS)
    }

    // Moving between the anchor's own children is still hovering the anchor; `mouseout` alone would
    // hide the tip every time the pointer crossed the button's text.
    const out = (event: MouseEvent): void => {
      if (anchor !== null && event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget)) return
      hide()
    }

    document.addEventListener('mouseover', over)
    document.addEventListener('mouseout', out)
    window.addEventListener('blur', hide)
    window.addEventListener('resize', hide)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('mouseover', over)
      document.removeEventListener('mouseout', out)
      window.removeEventListener('blur', hide)
      window.removeEventListener('resize', hide)
    }
  }, [])

  useLayoutEffect(() => {
    const element = tipRef.current
    if (tip === null || element === null) return
    const measured = element.getBoundingClientRect()
    const tipKeepOut = pageRect()
    const placed = placeTooltip(
      tip.anchor,
      { width: measured.width, height: measured.height },
      { width: window.innerWidth, height: window.innerHeight },
      tipKeepOut
    )
    if (placed === null) {
      // Nowhere the shell can draw it: hand the same sentence to the browser's own tooltip, which is
      // painted above the page view at any window size. One explanation either way, never two.
      tip.element.setAttribute('title', tip.text)
      setPosition(null)
      return
    }
    tip.element.removeAttribute('title')
    setPosition(placed)
  }, [tip])

  if (tip === null) return null
  return (
    <div
      className="reason-tip"
      ref={tipRef}
      role="status"
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        // One invisible frame between "text is set" and "where it goes": drawing it at 0,0 first is a
        // visible jump from the corner, and a `display:none` frame cannot be measured.
        visibility: position === null ? 'hidden' : 'visible'
      }}
    >
      {tip.text}
    </div>
  )
}
