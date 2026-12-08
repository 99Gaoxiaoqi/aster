/**
 * Where the page is, in viewport coordinates, for the boxes that have to stay off it.
 *
 * The page is a native `WebContentsView` (or, for a shell page, the `<div>` in that rectangle), so a DOM
 * box inside the rectangle is painted underneath and simply not there.
 *
 * Read, not cached. The rectangle is the one `App` measures for the native view, asked for at the moment
 * a box is placed: a cached copy would be stale exactly when it matters (a window resized while a menu
 * was open) and would need its own answer for "what is it before the first measurement". The cost is one
 * `getBoundingClientRect` inside a click or a hover, which is nothing next to being wrong.
 *
 * If the page is not in the document (a window with no page rectangle at all), there is nothing to keep
 * away from and the callers clamp to the window instead - the behaviour they had before this existed.
 */
export interface PageRect {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
}

export const pageRect = (): PageRect | null => {
  const element = document.querySelector('.page')
  if (element === null) return null
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
}
