/**
 * The "this page has stopped responding" dialog, as a state machine.
 *
 * Chromium reports a hang twice over: `unresponsive` while it lasts, `responsive` when it clears. A browser
 * has to do something with both, and the hard part is not showing a dialog - it is the three cases nobody
 * demonstrates:
 *
 *   A page that stays hung keeps sending `unresponsive`. Treating each one as a fresh hang restarts the
 *   clock and re-opens a dialog the user just dismissed. A page in trouble must not be able to nag.
 *
 *   A background page can recover while the dialog is about the foreground one. `responsive` for a
 *   different tab must not close a dialog the user is reading.
 *
 *   The user can choose "wait" and be wrong - the page may still be dead. Choosing "stop" after it already
 *   recovered must say what happened rather than silently doing nothing, because a button that does nothing
 *   is worse than no button.
 *
 * The state is plain data and every function is pure, so all of the above is testable without a browser.
 */

export type HangPhase = 'responsive' | 'hanging' | 'waiting'

export interface HangState {
  phase: HangPhase
  /** The tab the dialog is about. `null` when nothing is hanging. */
  tabId: number | null
  /** When the current hang started - the number the dialog shows, so it cannot drift on repeats. */
  since: number | null
  /** How many times the event arrived for the same hang, so a stuck page is visible in a log. */
  reports: number
}

export const initialHangState = (): HangState => ({ phase: 'responsive', tabId: null, since: null, reports: 0 })

export type HangEvent = { type: 'unresponsive' | 'responsive'; tabId: number; at: number }

/**
 * Applies one Chromium event.
 *
 * `unresponsive` for the tab already hanging keeps the original `since`: the clock measures the hang, not
 * the last report. `unresponsive` after the user chose to wait stays in `waiting` - they have already
 * answered this question, and an automatic re-open would be the browser arguing with them.
 */
export const applyHangEvent = (state: HangState, event: HangEvent): HangState => {
  if (event.type === 'unresponsive') {
    if (state.tabId === event.tabId && (state.phase === 'hanging' || state.phase === 'waiting')) {
      return { ...state, reports: state.reports + 1 }
    }
    return { phase: 'hanging', tabId: event.tabId, since: event.at, reports: 1 }
  }

  // `responsive` only clears the hang it is about. A background tab recovering must not close a dialog the
  // user is reading about a different tab.
  if (state.tabId !== event.tabId) return state
  // The tab id is kept deliberately: without it, a click on "stop" a moment after recovery can only say
  // "not hanging", when the useful answer is "it already recovered". `since` goes to null because there is
  // no hang to measure any more.
  return { phase: 'responsive', tabId: state.tabId, since: null, reports: state.reports }
}

/** The dialog, or `null` when nothing should be on screen. */
export const hangDialog = (state: HangState): { title: string; body: string; since: number } | null => {
  if (state.phase !== 'hanging' || state.tabId === null || state.since === null) return null
  return {
    title: 'Page unresponsive',
    body: 'This page has stopped responding. You can wait for it to recover, or stop it.',
    since: state.since
  }
}

/** The user chose to wait: dismiss the dialog, remember that the question was answered. */
export const chooseWait = (state: HangState): HangState =>
  state.phase === 'hanging' ? { ...state, phase: 'waiting' } : state

export type StopResult =
  | { stopped: true; tabId: number }
  | { stopped: false; reason: 'not-hanging' | 'already-recovered' }

/**
 * The user chose to stop the page.
 *
 * Refusals are values, not silence: the caller renders `reason` so a click that does nothing is impossible.
 * `already-recovered` is its own case because it is the one that looks like a bug - the page is fine, and
 * the right message is "it recovered", not "stop failed".
 */
export const chooseStop = (state: HangState): StopResult => {
  if (state.tabId === null) return { stopped: false, reason: 'not-hanging' }
  if (state.phase === 'responsive') return { stopped: false, reason: 'already-recovered' }
  return { stopped: true, tabId: state.tabId }
}

/**
 * How long a page must be unresponsive before the dialog is fair. Chromium already waits, so this is a
 * second, smaller guard: a dialog that appears instantly on a slow load teaches people to dismiss it
 * without reading, and then it is useless the one time it matters.
 */
export const HANG_GRACE_MS = 1_500

/** Whether the dialog should be on screen yet, given the hang started at `since`. */
export const dialogDue = (state: HangState, now: number): boolean =>
  state.phase === 'hanging' && state.since !== null && now - state.since >= HANG_GRACE_MS
