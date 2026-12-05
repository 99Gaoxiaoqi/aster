// What a page's `window.open` becomes in Aster.
//
// A page can ask for a new window three ways that matter here: a plain link with `target="_blank"`
// (a foreground tab), Ctrl/middle-click on any link (a background tab), and `window.open` from a
// script. Electron reports all of them through `setWindowOpenHandler`, with a disposition saying
// which one it was. The handler used to ignore the disposition entirely and open every request as a
// background tab, so the thing the person clicked appeared behind the page they were reading: from
// the outside, nothing happened.
//
// This module answers only "front or back" and "did the page ask for a popup", because those are the
// two facts the caller needs and the two that can be checked without a window. The tab itself is made
// by the browser manager, which adopts the page's own webContents (see `browser-manager.ts`).
//
// A popup stays a tab. Aster's window is one BrowserWindow holding a strip of WebContentsViews; a
// second native window would have its own session surface, menu, close path and memory budget, and
// none of those are decided here. Adoption keeps `window.opener`, so a sign-in flow that waits on
// the popup still completes; it just completes in a tab.

/** The dispositions Chromium reports for a window open request. Unknown strings are read as `default`. */
export type WindowOpenDisposition = 'default' | 'foreground-tab' | 'background-tab' | 'new-window' | 'other'

export interface WindowOpenRequest {
  /** Electron's `disposition`; it is a string so an unfamiliar future value cannot crash the page. */
  readonly disposition: string
  /** Electron's `features`: the comma-separated list a script passed to `window.open`. */
  readonly features?: string
}

export interface WindowOpenPlan {
  /** Whether the new tab comes to the front. */
  readonly active: boolean
  /**
   * Whether the page asked for a sized window (an OAuth sign-in, a share sheet). It is still opened as
   * a tab; the flag exists so the popup guard can require a real click for exactly this case.
   */
  readonly popup: boolean
}

/**
 * The features of a `window.open` call, lower-cased, with the value it was given.
 *
 * Chromium accepts `name=value` pairs separated by commas, and also bare `popup`; the last occurrence
 * wins, which is what `Map.set` gives while walking left to right.
 */
const featureMap = (features: string | undefined): Map<string, string> => {
  const tokens = new Map<string, string>()
  for (const part of (features ?? '').split(',')) {
    const separator = part.indexOf('=')
    const key = (separator === -1 ? part : part.slice(0, separator)).trim().toLowerCase()
    if (key === '') continue
    tokens.set(key, separator === -1 ? '' : part.slice(separator + 1).trim().toLowerCase())
  }
  return tokens
}

/** A feature's boolean: given without a value, `yes`, `true` or a non-zero number is on. */
const enabled = (tokens: Map<string, string>, key: string, otherwise: boolean): boolean => {
  if (!tokens.has(key)) return otherwise
  const value = tokens.get(key) ?? ''
  if (value === '' || value === 'yes' || value === 'true') return true
  const number = Number.parseInt(value, 10)
  return Number.isNaN(number) ? false : number !== 0
}

/**
 * Whether a feature list describes a popup rather than a plain new window.
 *
 * This is Chrome's own reading of the list (a window that names no location or toolbar, no menu bar,
 * or is not resizable, is a popup; `popup` overrides all of it) and it matters because Electron
 * reports both a resizeable `window.open` window and a dialog-sized sign-in window as `new-window`.
 * The distinction is what the popup guard uses.
 */
export const popupRequested = (features: string | undefined): boolean => {
  const tokens = featureMap(features)
  if (tokens.size === 0) return false
  if (tokens.has('popup')) return enabled(tokens, 'popup', false)
  if (!enabled(tokens, 'location', false) && !enabled(tokens, 'toolbar', false)) return true
  if (!enabled(tokens, 'menubar', false)) return true
  if (!enabled(tokens, 'resizable', true)) return true
  if (!enabled(tokens, 'scrollbars', false)) return true
  return !enabled(tokens, 'status', false)
}

/**
 * How one window open request is presented.
 *
 * Only a background-tab request stays behind. Everything else is brought to the front, because the
 * person did something to cause it: a `target="_blank"` link, a middle click, a script that opened a
 * window in answer to a click. The old handler's mistake was treating absence of an explicit
 * foreground request as "background"; Chrome's default for a link click is the opposite.
 */
export const planWindowOpen = (request: WindowOpenRequest): WindowOpenPlan => {
  const disposition = (request.disposition || 'default').trim().toLowerCase() as WindowOpenDisposition
  if (disposition === 'background-tab') return { active: false, popup: false }
  return {
    active: true,
    popup: disposition === 'new-window' && popupRequested(request.features)
  }
}

/**
 * How long after the last real click or keypress a script may still open a popup.
 *
 * Chromium's own popup blocker uses the user gesture flag; Electron hands these to the handler either
 * way, so a page that opens windows on a timer would otherwise be able to fill the strip. 1.5s is
 * long enough for a click handler to run a request and an OAuth hop, and short enough that a delayed
 * script is treated as what it is.
 */
export const POPUP_GESTURE_MS = 1500

/** Whether the request arrived close enough to a real input to be the person's. */
export const hasRecentInput = (lastInputAt: number | undefined, now: number): boolean =>
  typeof lastInputAt === 'number' && now - lastInputAt <= POPUP_GESTURE_MS
