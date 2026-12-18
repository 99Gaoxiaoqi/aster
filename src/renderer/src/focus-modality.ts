/**
 * Which device is driving the interface: the pointer, or the keyboard.
 *
 * Why a modality at all: `:focus-visible` cannot answer this for a text field. A browser matches it for
 * any focus on `input`/`textarea`, including a mouse click, because a text field always wants a caret
 * and the UA shows its ring either way. So a rule that says "a ring for keyboard users" cannot be
 * written in pure CSS for the two fields this product cares about - the address bar and the composer -
 * and the way out is one attribute the CSS can read.
 *
 * The attribute is `<html data-input="pointer|keyboard">`:
 *
 *   - `pointerdown` (capture) sets `pointer`;
 *   - only navigation keys set `keyboard`: Tab, the four arrows, Home, End, PageUp, PageDown.
 *
 * Typing a letter must never flip the modality. A person typing in the composer is not navigating, and
 * a ring appearing around the card while they type is exactly the noise this change exists to remove.
 * That is the assertion a future edit is most likely to break, so it is pinned by a test rather than a
 * comment.
 */

export type InputModality = 'pointer' | 'keyboard'

/**
 * Keys that move focus or scroll the page - the ones a keyboard user presses to get somewhere.
 *
 * Deliberately not "any key": letters, Space, Enter and Escape are input and actions, not navigation.
 * `Tab` covers Shift+Tab as well, because the key is the same.
 */
const NAVIGATION_KEYS: ReadonlySet<string> = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])

/** Whether a key press is navigation, and therefore evidence of a keyboard user. */
export const isNavigationKey = (key: string): boolean => NAVIGATION_KEYS.has(key)

/**
 * Start tracking the modality, and answer the function that stops.
 *
 * Capture on `window`, so a handler that stops propagation in the page cannot hide the modality from the
 * stylesheet. The initial value is `pointer`: a window that has not been touched yet shows no ring.
 */
export const installFocusModality = (root: HTMLElement = document.documentElement): (() => void) => {
  root.dataset.input = 'pointer'

  const pointer = (): void => {
    if (root.dataset.input !== 'pointer') root.dataset.input = 'pointer'
  }
  const key = (event: KeyboardEvent): void => {
    if (!isNavigationKey(event.key)) return
    if (root.dataset.input !== 'keyboard') root.dataset.input = 'keyboard'
  }

  window.addEventListener('pointerdown', pointer, true)
  window.addEventListener('keydown', key, true)
  return () => {
    window.removeEventListener('pointerdown', pointer, true)
    window.removeEventListener('keydown', key, true)
  }
}

/**
 * Where Tab (or Shift+Tab) moves inside a modal: the next focusable element in document order, wrapping
 * from the last back to the first and from the first back to the last.
 *
 * A current element that is not in the list (a pane swapped under focus, so focus fell to <body>) enters
 * from the near end. Returns null for an empty list, so the caller can still keep the key from walking
 * out into the page behind the modal.
 */
export const nextFocusable = <T>(items: readonly T[], current: unknown, backwards: boolean): T | null => {
  if (items.length === 0) return null
  const at = items.indexOf(current as T)
  if (at === -1) return (backwards ? items[items.length - 1] : items[0]) ?? null
  return items[(at + (backwards ? -1 : 1) + items.length) % items.length] ?? null
}
