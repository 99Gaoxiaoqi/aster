/**
 * Which messages in the transcript are actually new.
 *
 * The transcript is a list that is replaced wholesale by `agent:state` - a saved conversation on
 * startup, a restored chat, a reload. A rise animation on every `.message` mount therefore means the
 * whole history "arrives" again after a restart: the opposite of explaining a state change, and a
 * large number of composited layers created in one frame on a long conversation.
 *
 * This is the pure half of the same gate the sidebar uses (`motion-live`): the first transcript of a
 * conversation is history and does not move; a message appended after it is a change and does. Chat
 * switches reset the answer, so switching conversations does not replay the history either.
 *
 * It is a reducer rather than a React hook so the three cases that are easy to get wrong - first load,
 * append, chat switch - can be asked without a browser.
 */

export interface ArrivalState {
  readonly chatId: string | null
  /** The ids that were present at the last observation. Removed ids are forgotten on purpose. */
  readonly ids: readonly string[]
}

export interface ArrivalResult {
  /** Message ids that were not in the previous observation and should animate once. */
  readonly animate: readonly string[]
  /** True on the first observation and on a chat switch: nothing animates, everything is remembered. */
  readonly reset: boolean
  readonly state: ArrivalState
}

export const arrivalsFor = (
  previous: ArrivalState | null,
  chatId: string | null,
  ids: readonly string[]
): ArrivalResult => {
  const next: ArrivalState = { chatId, ids: [...ids] }
  if (previous === null || previous.chatId !== chatId) {
    return { animate: [], reset: true, state: next }
  }
  const known = new Set(previous.ids)
  return { animate: ids.filter((id) => !known.has(id)), reset: false, state: next }
}
