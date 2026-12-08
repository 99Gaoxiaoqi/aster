/**
 * What one recorded page event looks like as it crosses from the page to main.
 *
 * The page half of recording is a script in an isolated world (`main/record-script.ts`), which has no
 * `ipcRenderer`; it can only `postMessage`. The relay that *can* reach main is a preload slice
 * (`preload/page-recorder.ts`), and its whole job is to carry one shape across the boundary. This file
 * is that shape, in one place, because two processes and a test all have to agree about it.
 *
 * ## Why the step is not typed here
 *
 * A step's meaning - which actions exist, what a target must carry, what a password becomes - belongs
 * to `main/skill-recorder.ts`, next to the file format it produces. Typing the action list twice would
 * let the page offer an action the recorder refuses, or the recorder refuse one the page can produce,
 * and both failures are silent: the recording saves with fewer steps than the person performed.
 *
 * So the page sends an object and main judges it. This module only decides whether a message is
 * *ours*: anything else on the page's `postMessage` traffic (an app's own widgets, an extension) must
 * cost one comparison and be dropped without being looked at.
 */

/** Marks a `postMessage` payload as a recorded step rather than anything else the page sends. */
export const RECORD_MESSAGE_SOURCE = 'aster-record'

/** Page to main: one recorded step. Sent by the preload relay, handled in `main/index.ts`. */
export const RECORD_STEP_CHANNEL = 'aster:record:step'

/** The isolated world the capture script runs in; its own number, like the selection bar's. */
export const RECORD_WORLD = 1901

/** A step as the page describes it: shaped like a recorder event, judged by `recordStep`. */
export type PageStep = Record<string, unknown>

/**
 * The step in a page message, or `null` when the message is not ours.
 *
 * Deliberately shallow: it checks the marker and that a step object came with it, and nothing inside
 * the step. A page that lies about an action gets a step the recorder refuses, which is the same
 * outcome as a page that sent nothing - and that outcome is already tested.
 */
export const pageStepOf = (data: unknown): PageStep | null => {
  if (typeof data !== 'object' || data === null) return null
  const message = data as { source?: unknown; step?: unknown }
  if (message.source !== RECORD_MESSAGE_SOURCE) return null
  if (typeof message.step !== 'object' || message.step === null) return null
  return message.step as PageStep
}
