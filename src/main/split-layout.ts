/**
 * Where two panes go when a tab is shown beside its neighbour.
 *
 * Split view is arithmetic before it is a feature: the content area is a rectangle, and two panes are
 * that rectangle cut in half with a gap between them. Done as a pure function so the awkward cases -
 * an odd number of pixels, a gap wider than the area, a window dragged almost shut - can be tested
 * without a window, and so the answer is the same every time it is asked.
 *
 * Three decisions worth writing down:
 *
 *   The gap is taken out of the middle, not added around the edges. Two panes and a gap must fit
 *   exactly inside the content rectangle; a layout that overflows by the gap shows the right pane
 *   clipped by the window frame, which reads as a resize bug.
 *
 *   An odd pixel goes to the left pane. Someone has to get it; picking a side and always picking that
 *   side means the split looks the same after every resize instead of flipping back and forth.
 *
 *   Too small means no split. Below a floor the two panes are unusable, and drawing two slivers is
 *   worse than declining - the caller is told, rather than handed a rectangle nobody can use.
 */

export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface SplitLayout {
  readonly left: Rect
  readonly right: Rect
}

/** The gap between panes, in pixels. Matches the row rhythm the rest of the chrome uses. */
export const SPLIT_GAP = 8

/** Below this a pane cannot show a page, so the split is refused rather than drawn. */
export const MIN_PANE_WIDTH = 240

/**
 * Two panes side by side, or null when the area is too small to be worth splitting.
 *
 * Widths are rounded down and the left pane takes the remainder, so `left.width + gap + right.width`
 * is exactly `bounds.width` for every input - the property the test asserts, and the one that keeps a
 * pane from being clipped by the window.
 */
export const splitRects = (bounds: Rect, gap: number = SPLIT_GAP): SplitLayout | null => {
  const width = Math.max(0, Math.round(bounds.width))
  const height = Math.max(0, Math.round(bounds.height))
  const spacing = Math.max(0, Math.round(gap))

  const usable = width - spacing
  if (usable < MIN_PANE_WIDTH * 2) return null

  const right = Math.floor(usable / 2)
  const left = usable - right

  const x = Math.round(bounds.x)
  const y = Math.round(bounds.y)

  return {
    left: { x, y, width: left, height },
    right: { x: x + left + spacing, y, width: right, height }
  }
}
