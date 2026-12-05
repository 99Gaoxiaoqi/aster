/**
 * Where the selection bar goes, and whether it should exist at all.
 *
 * The bar floats over a page the person is reading, so every rule here is about not getting in the way:
 *
 *   A selection of one character is almost always an accident - a click that caught a letter, or a double click on
 *   a word boundary. One character is not worth four buttons landing on top of the paragraph.
 *
 *   The bar sits above the selection when there is room and below when there is not, and it never overlaps the
 *   selection itself. "Annotation that covers the text it annotates" is the failure mode this file exists to avoid.
 *
 *   Everything is clamped into the viewport, because a selection at the right edge would otherwise put three of the
 *   four buttons off screen.
 *
 * The input is plain geometry, so this can be tested without a page, a selection, or a window.
 */

export interface SelectionRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface Viewport {
  readonly width: number
  readonly height: number
}

export interface BarSize {
  readonly width: number
  readonly height: number
}

export interface Placement {
  readonly top: number
  readonly left: number
  /** Which side of the selection the bar ended up on, so a caller can add an arrow without re-deriving it. */
  readonly side: 'above' | 'below'
}

/** Distance kept between the bar and the selection, and between the bar and the window edge. */
export const BAR_GAP = 8
export const VIEWPORT_MARGIN = 8

/**
 * Whether a selection deserves a bar.
 *
 * Length is measured on the trimmed text: selecting a paragraph and a trailing newline is still a paragraph, and
 * two characters of whitespace is not a selection anybody meant.
 */
export const shouldShowSelectionBar = (text: string, rect: SelectionRect): boolean => {
  if (text.trim().length <= 1) return false
  // A zero-sized rect is what a collapsed range reports; drawing at it would put the bar at the caret.
  return rect.width > 0 && rect.height > 0
}

const clamp = (value: number, min: number, max: number): number => (max < min ? min : Math.min(Math.max(value, min), max))

/**
 * Place the bar next to the selection without covering it.
 *
 * Above is preferred because the reading order puts the eye below the previous line, and a bar that appears under a
 * selection hides the line the person is about to read next.
 */
export const placeSelectionBar = (
  rect: SelectionRect,
  viewport: Viewport,
  bar: BarSize
): Placement => {
  const roomAbove = rect.y - BAR_GAP - bar.height
  const fitsAbove = roomAbove >= VIEWPORT_MARGIN
  const fitsBelow = rect.y + rect.height + BAR_GAP + bar.height <= viewport.height - VIEWPORT_MARGIN

  // Prefer above; fall back to below when there is no room and below does fit; when neither fits, take whichever
  // side has more space rather than choosing arbitrarily - the bar has to go somewhere.
  const side: 'above' | 'below' = fitsAbove ? 'above' : fitsBelow ? 'below' : roomAbove >= 0 ? 'above' : 'below'
  const top = side === 'above' ? rect.y - BAR_GAP - bar.height : rect.y + rect.height + BAR_GAP

  const centred = rect.x + rect.width / 2 - bar.width / 2
  const left = clamp(centred, VIEWPORT_MARGIN, Math.max(VIEWPORT_MARGIN, viewport.width - bar.width - VIEWPORT_MARGIN))

  return {
    top: clamp(top, VIEWPORT_MARGIN, Math.max(VIEWPORT_MARGIN, viewport.height - bar.height - VIEWPORT_MARGIN)),
    left,
    side
  }
}

/** Whether two rectangles overlap. Used by the tests to state the promise directly rather than by eye. */
export const overlaps = (a: SelectionRect, b: SelectionRect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/**
 * The bar's width, measured from the labels it will draw.
 *
 * Placement runs in main before the page has drawn anything, so the size it places cannot be measured;
 * it has to be estimated. The estimate is deliberately generous: a bar placed for a narrower width
 * than it really has hangs off the right edge, while a few pixels of spare room only moves it left.
 *
 * The arithmetic: 8px of bar padding, 16px of button padding and 4px between buttons, and text at the
 * bar's own 12px system font (CJK glyphs are about twice a Latin letter; the eye emoji is wider).
 * It is exported so a test can pin that a longer label never yields a narrower bar.
 */
export const selectionBarSize = (labels: readonly string[], maxWidth: number): BarSize => {
  const textWidth = (label: string): number => {
    let width = 0
    for (const character of label) {
      const code = character.codePointAt(0) ?? 0
      if (code > 0xffff) width += 24
      else if (code >= 0x2e80) width += 14
      else width += 7.5
    }
    return width
  }
  const raw = labels.reduce((sum, label) => sum + textWidth(label) + 16, 0) + Math.max(0, labels.length - 1) * 4 + 8
  return { width: Math.round(Math.max(1, Math.min(raw, maxWidth))), height: 32 }
}
