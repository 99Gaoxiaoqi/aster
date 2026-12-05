/**
 * The selection bar's wire format: two channel names, the event union, and the parsers for both directions.
 *
 * Shared rather than owned by the page preload because both ends read it: the preload produces these events,
 * main consumes them, and the page script posts the raw message the preload turns into one. A file that lives
 * in `src/preload` cannot be imported by main without making main depend on code that runs inside a page -
 * which is the direction the preload split exists to prevent.
 */

export const SELECTION_MESSAGE_SOURCE = 'aster-selection'
import { selectionTargetOf, type SelectionTargetInfo } from './selection-write'

export const SELECTION_EVENT_CHANNEL = 'aster:selection:event'

/** The channel main uses to hand back a computed position. */
export const SELECTION_PLACE_CHANNEL = 'aster:selection:place'

export interface SelectionRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type SelectionEvent =
  | { readonly kind: 'clear' }
  | {
      readonly kind: 'select'
      readonly text: string
      readonly rect: SelectionRect
      /** Where the selection came from, so the bar can offer write actions only for a field. */
      readonly target?: SelectionTargetInfo
    }
  | {
      readonly kind: 'action'
      readonly action: string
      readonly text: string
      /** The box the bar was drawn over: the result card is placed relative to it, not to the caret. */
      readonly rect?: SelectionRect
      readonly target?: SelectionTargetInfo
    }

const isRect = (value: unknown): value is SelectionRect => {
  if (typeof value !== 'object' || value === null) return false
  const rect = value as Record<string, unknown>
  return ['x', 'y', 'width', 'height'].every((key) => typeof rect[key] === 'number' && Number.isFinite(rect[key]))
}

/**
 * Whether a `message` event came from our page script rather than from the page itself.
 *
 * The page can post anything with any shape, so this is the whole trust boundary of this slice: only messages
 * carrying our source tag, from *this* window, with a shape we can act on, are forwarded.
 */
/**
 * The event itself, without the tag the page world puts on its messages.
 *
 * Two parsers rather than one, because there are two different messages on the wire and they are not the same
 * shape: the page world posts a *tagged* message, and the relay forwards the *normalised* event with the tag
 * stripped. Main validated the forwarded event with the tagged-message parser, which rejected every one of
 * them - seen in a real window as `bar request ignored: payload-rejected` with the bar never appearing.
 * One parser for both shapes would have the same bug again, one refactor later.
 */
export const selectionEventOf = (data: unknown): SelectionEvent | null => {
  if (typeof data !== 'object' || data === null) return null
  const message = data as Record<string, unknown>

  if (message.kind === 'clear') return { kind: 'clear' }

  if (message.kind === 'select') {
    const text = typeof message.text === 'string' ? message.text : ''
    // The page script already refuses short selections; this repeats the rule at the boundary, because a page
    // can post a message itself and the bar must not appear for a one-character or empty selection.
    if (text.trim().length <= 1) return null
    if (!isRect(message.rect)) return null
    const target = selectionTargetOf(message.target)
    return { kind: 'select', text, rect: message.rect, ...(target === null ? {} : { target }) }
  }

  if (message.kind === 'action') {
    const action = typeof message.action === 'string' ? message.action : ''
    const text = typeof message.text === 'string' ? message.text : ''
    if (action === '') return null
    // The actions that act on a selection need it; the eye button hides the bar for a site and
    // carries no text. Requiring text from every action silently dropped that button: the page sent
    // the action, main rejected the payload, and the only symptom was a bar that never went away.
    if (
      (action === 'copy' ||
        action === 'translate' ||
        action === 'explain' ||
        action === 'ask' ||
        action === 'rewrite') &&
      text.trim().length <= 1
    ) {
      return null
    }
    const rect = isRect(message.rect) ? message.rect : null
    const target = selectionTargetOf(message.target)
    return {
      kind: 'action',
      action,
      text,
      ...(rect === null ? {} : { rect }),
      ...(target === null ? {} : { target })
    }
  }

  return null
}

/**
 * A message from the page world: ours by tag, and then an event.
 *
 * The tag is the whole trust boundary of this slice - the page can post anything, with any shape, and only
 * messages carrying our source are considered. Everything after that check is the same validation main does.
 */
export const selectionMessageOf = (data: unknown): SelectionEvent | null => {
  if (typeof data !== 'object' || data === null) return null
  const message = data as Record<string, unknown>
  if (message.source !== SELECTION_MESSAGE_SOURCE) return null
  return selectionEventOf(message)
}

/** One button on the bar. Main owns the words, because the interface language is a main-side setting. */
export interface SelectionActionSpec {
  readonly id: string
  readonly label: string
  readonly title?: string
  /**
   * The text the button acts on, carried with the button rather than read again when it is pressed.
   *
   * The page has already selected this text and main has already validated it; asking the page for the
   * selection a second time would answer with whatever is selected at click time, which is not always
   * what the bar was drawn over (a click clears the selection first on some pages).
   */
  readonly text?: string
}

export interface SelectionPlacement {
  readonly x: number
  readonly y: number
  readonly actions: readonly SelectionActionSpec[]
}

/** What main hands back: a position it computed, and the buttons for it. */
export const placeOf = (data: unknown): SelectionPlacement | null => {
  if (typeof data !== 'object' || data === null) return null
  const value = data as Record<string, unknown>
  if (value.kind !== 'place') return null
  const { x, y } = value
  if (typeof x !== 'number' || typeof y !== 'number') return null
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const actions: SelectionActionSpec[] = []
  if (Array.isArray(value.actions)) {
    for (const entry of value.actions) {
      if (typeof entry !== 'object' || entry === null) continue
      const action = entry as Record<string, unknown>
      if (typeof action.id !== 'string' || action.id === '' || typeof action.label !== 'string' || action.label === '') continue
      actions.push({
        id: action.id,
        label: action.label,
        ...(typeof action.title === 'string' && action.title !== '' ? { title: action.title } : {}),
        ...(typeof action.text === 'string' ? { text: action.text } : {})
      })
    }
  }
  return { x, y, actions }
}


