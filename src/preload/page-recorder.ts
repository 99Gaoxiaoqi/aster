/**
 * The page-side relay for recording.
 *
 * The capture script (`main/record-script.ts`) runs in an isolated world with no `ipcRenderer`, so it
 * can only report through `window.postMessage`. This slice is the half that can reach main, and its
 * whole job is to carry one shape across the boundary.
 *
 * What it deliberately does not do:
 *
 *   * it exposes nothing on `window` - the page keeps posting a message and this listens;
 *   * it logs nothing - a tab that is not being recorded must produce no new lines;
 *   * it decides nothing. Whether a step is legal, and whether a recording is open at all, is main's
 *     answer: a relay that filtered would be a second set of rules, and the two would drift.
 */
import { RECORD_STEP_CHANNEL, pageStepOf } from '../shared/record-protocol'

/** The one thing this slice needs from Electron, named so a test can supply a fake. */
export interface RecordIpc {
  send: (channel: string, payload: unknown) => void
}

/** The `window` surface the relay touches: one listener, no polling. */
export interface RecordWindow {
  addEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
}

export const installRecordRelay = (input: { ipc: RecordIpc; window: RecordWindow }): void => {
  input.window.addEventListener('message', (event) => {
    const step = pageStepOf(event.data)
    if (step !== null) input.ipc.send(RECORD_STEP_CHANNEL, step)
  })
}
