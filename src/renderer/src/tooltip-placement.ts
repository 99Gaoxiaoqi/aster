/**
 * Where a tooltip goes so it never covers the control it describes.
 *
 * The native `title` tooltip is drawn by the OS and cannot be blamed for a layout; this is for the
 * controls that explain themselves in the shell (a disabled button's reason), where a plain "always
 * below" places the tip over the next control or off the window at the sidebar's foot - and a tip that
 * covers its own button takes the pointer and the next click.
 *
 * The rule, in order: below if it fits, above if it fits, beside if that fits, and otherwise the side
 * with more room, clamped inside the window. A shadow is drawn outside the box, so the gap is part of
 * the placement: `gap` is large enough to hold it.
 */

export interface TooltipRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export interface TooltipSize {
  readonly width: number
  readonly height: number
}

export interface TooltipViewport {
  readonly width: number
  readonly height: number
}

export type TooltipSide = 'below' | 'above' | 'right' | 'left'

export interface TooltipPosition {
  readonly left: number
  readonly top: number
  readonly side: TooltipSide
}

/** The space between the control and the tip: the tip's shadow lives here, not over the control. */
export const TOOLTIP_GAP = 10
/** Keep this much clear of the window's edges. */
export const TOOLTIP_MARGIN = 6

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, high))

/**
 * The position of a tip of `size` for a control at `anchor`.
 *
 * `side` says what happened, which is what a test can assert without reproducing pixel arithmetic:
 * moving a button to the bottom of the window must flip the tip above it, not merely move it.
 *
 * `null` means "there is no position that satisfies the keep-out", and it is returned only when a
 * keep-out was given: the caller falls back to a native tooltip rather than drawing half a sentence.
 */
export const placeTooltip = (
  anchor: TooltipRect,
  size: TooltipSize,
  viewport: TooltipViewport,
  keepOut: TooltipRect | null = null,
  gap = TOOLTIP_GAP,
  margin = TOOLTIP_MARGIN
): TooltipPosition | null => {
  const maxLeft = Math.max(margin, viewport.width - size.width - margin)
  const maxTop = Math.max(margin, viewport.height - size.height - margin)
  const centeredLeft = clamp((anchor.left + anchor.right) / 2 - size.width / 2, margin, maxLeft)
  const centeredTop = clamp((anchor.top + anchor.bottom) / 2 - size.height / 2, margin, maxTop)

  /**
   * A position the tip may not take: inside the page's rectangle it would be painted under the native
   * view, so the tip has to be somewhere else - the topbar row above a control, or beside it in the
   * sidebar. `null` keep-out is the old behaviour (clamp to the window), which is what a surface without
   * a measured page falls back to.
   */
  const covered = (left: number, top: number): boolean =>
    keepOut !== null &&
    left + size.width > keepOut.left &&
    left < keepOut.right &&
    top + size.height > keepOut.top &&
    top < keepOut.bottom

  const below = anchor.bottom + gap
  if (below + size.height <= viewport.height - margin && !covered(centeredLeft, below)) {
    return { left: centeredLeft, top: below, side: 'below' }
  }
  const above = anchor.top - gap - size.height
  if (above >= margin && !covered(centeredLeft, above)) return { left: centeredLeft, top: above, side: 'above' }

  // Neither above nor below fits: a control at a window's side has room beside it, which is the same
  // rule turned ninety degrees.
  const right = anchor.right + gap
  if (right + size.width <= viewport.width - margin && !covered(right, centeredTop)) {
    return { left: right, top: centeredTop, side: 'right' }
  }
  const left = anchor.left - gap - size.width
  if (left >= margin && !covered(left, centeredTop)) return { left, top: centeredTop, side: 'left' }

  // Nowhere fits. With a page to keep off, "nowhere" is a real answer: a tip clamped into what room is
  // left would be half off the window (unreadable) or under the page view (invisible) - the caller draws
  // a native tooltip instead, which the browser paints above the page view at any window size. Without a
  // page rectangle there is only the window, and the side with more room inside it is still the answer.
  if (keepOut !== null) return null
  const roomBelow = viewport.height - anchor.bottom
  const roomAbove = anchor.top
  if (roomBelow >= roomAbove) return { left: centeredLeft, top: clamp(below, margin, maxTop), side: 'below' }
  return { left: centeredLeft, top: clamp(above, margin, maxTop), side: 'above' }
}
