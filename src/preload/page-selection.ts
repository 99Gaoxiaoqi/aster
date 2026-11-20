// The page-side relay for the selection bar.
//
// The bar's DOM lives in the page's own world (`selection-bar-script.ts`), which has no `ipcRenderer`: it can
// report a selection through `window.postMessage` and nothing more. This slice is the half that *can* talk to
// main, so its whole job is to carry two shapes across the boundary and add no third one.
//
// What it deliberately does not do:
//
//   * it exposes nothing on `window`. The page world already posts a message; the page world keeps posting a
//     message. No `__asterSelection` global, no callback the page can call.
//   * it logs nothing. The requirement for this slice is that opening a tab and doing nothing produces zero
//     new lines - so there is no `console.` anywhere in this file, not even a debug one.
//   * it does not poll or measure on a timer. One `message` listener, which returns immediately for every
//     message that is not ours.

/** The tag the page world puts on its own messages. Anything else on `message` is not for us. */
export const SELECTION_MESSAGE_SOURCE = 'aster-selection'

/** The channel main listens on. One name, used by both sides. */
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
    }
  | { readonly kind: 'action'; readonly action: string; readonly text: string }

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
export const selectionMessageOf = (data: unknown): SelectionEvent | null => {
  if (typeof data !== 'object' || data === null) return null
  const message = data as Record<string, unknown>
  if (message.source !== SELECTION_MESSAGE_SOURCE) return null

  if (message.kind === 'clear') return { kind: 'clear' }

  if (message.kind === 'select') {
    const text = typeof message.text === 'string' ? message.text : ''
    // The page script already refuses short selections; this repeats the rule at the boundary, because a page
    // can post a message itself and the bar must not appear for a one-character or empty selection.
    if (text.trim().length <= 1) return null
    if (!isRect(message.rect)) return null
    return { kind: 'select', text, rect: message.rect }
  }

  if (message.kind === 'action') {
    const action = typeof message.action === 'string' ? message.action : ''
    const text = typeof message.text === 'string' ? message.text : ''
    if (action === '' || text.trim().length <= 1) return null
    return { kind: 'action', action, text }
  }

  return null
}

/** What main hands back: a position it computed, for a bar already in the page. */
export const placeOf = (data: unknown): { readonly x: number; readonly y: number } | null => {
  if (typeof data !== 'object' || data === null) return null
  const value = data as Record<string, unknown>
  if (value.kind !== 'place') return null
  const { x, y } = value
  if (typeof x !== 'number' || typeof y !== 'number') return null
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

/** The two things this slice needs from Electron, named so a test can supply fakes. */
export interface SelectionIpc {
  send: (channel: string, payload: unknown) => void
  on: (channel: string, listener: (event: unknown, payload: unknown) => void) => void
}

/** The `window` surface the relay touches. Narrow on purpose: a test fake does not need a real DOM. */
export interface SelectionWindow {
  addEventListener: (type: 'message', listener: (event: MessageEventLike) => void) => void
  postMessage: (message: unknown, target: string) => void
}

/** The parts of a `message` event we read. */
export interface MessageEventLike {
  readonly data: unknown
  readonly source: unknown
}

/** Everything the relay needs, passed in so it can be tested without a browser. */
export interface SelectionEnv {
  readonly ipc: SelectionIpc
  readonly window: SelectionWindow
}

/**
 * Installs the relay. Called once per page.
 *
 * Both listeners bail out immediately unless the message carries our tag: for an ordinary page doing nothing,
 * the cost is one comparison per `postMessage`, and nothing is sent to main at all.
 */
export const installSelectionRelay = (env: SelectionEnv): void => {
  env.window.addEventListener('message', (event) => {
    // `event.source !== window` would also match a frame; comparing identity is the cheap way to ignore
    // messages from inside iframes, which are not the frame the person selected text in.
    if (event.source !== env.window) return
    const selection = selectionMessageOf(event.data)
    if (selection === null) return
    env.ipc.send(SELECTION_EVENT_CHANNEL, selection)
  })

  env.ipc.on(SELECTION_PLACE_CHANNEL, (_event, payload) => {
    const place = placeOf(payload)
    if (place === null) return
    // Back into the page world through the same channel the page script already listens on, so there is one
    // protocol rather than two.
    env.window.postMessage({ source: SELECTION_MESSAGE_SOURCE, kind: 'place', ...place }, '*')
  })
}
