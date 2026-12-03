import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { DISABLED_HINT_MS } from './disabled-reason-model'

/**
 * Why a disabled control cannot be used, after two seconds of hovering it.
 *
 * A disabled button with no reason is indistinguishable from a broken one. The reason is carried as
 * `data-disabled-reason` on the control itself - so the element that is disabled is also the element
 * that explains itself - and one layer at the root draws the tip, instead of every control owning a
 * timer and a child element.
 *
 * Two seconds, not on arrival: a pointer crossing a toolbar on its way somewhere else must not open
 * a tooltip over the thing it is about to press.
 */
export function DisabledReasonLayer(): ReactElement | null {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null)

  useEffect(() => {
    let timer = 0
    let anchor: Element | null = null

    const hide = (): void => {
      window.clearTimeout(timer)
      anchor = null
      setTip(null)
    }

    const over = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target.closest('[data-disabled-reason]') : null
      if (target === anchor) return
      window.clearTimeout(timer)
      anchor = target
      setTip(null)
      if (target === null) return
      const text = target.getAttribute('data-disabled-reason') ?? ''
      if (text === '') return
      timer = window.setTimeout(() => {
        const rect = target.getBoundingClientRect()
        setTip({
          text,
          x: Math.max(4, Math.min(rect.left, window.innerWidth - 280)),
          y: rect.bottom + 6
        })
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
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('mouseover', over)
      document.removeEventListener('mouseout', out)
      window.removeEventListener('blur', hide)
    }
  }, [])

  if (tip === null) return null
  return (
    <div className="reason-tip" role="status" style={{ left: tip.x, top: tip.y }}>
      {tip.text}
    </div>
  )
}
