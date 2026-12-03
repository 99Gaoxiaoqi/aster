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

import { SELECTION_EVENT_CHANNEL, SELECTION_MESSAGE_SOURCE, SELECTION_PLACE_CHANNEL, placeOf, selectionMessageOf } from '../shared/selection-protocol'

// The protocol moved to src/shared/selection-protocol.ts because main reads it too. Re-exported so this
// file stays the one place the page side is described.
export {
  SELECTION_EVENT_CHANNEL,
  SELECTION_MESSAGE_SOURCE,
  SELECTION_PLACE_CHANNEL,
  placeOf,
  selectionEventOf,
  selectionMessageOf,
  type SelectionEvent,
  type SelectionRect
} from '../shared/selection-protocol'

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
    if (typeof payload === 'object' && payload !== null && (payload as { kind?: unknown }).kind === 'clear') {
      env.window.postMessage({ source: SELECTION_MESSAGE_SOURCE, kind: 'clear' }, '*')
      return
    }
    const place = placeOf(payload)
    if (place === null) return
    // Back into the page world through the same channel the page script already listens on, so there is one
    // protocol rather than two.
    env.window.postMessage({ source: SELECTION_MESSAGE_SOURCE, kind: 'place', ...place }, '*')
  })
}
