import type { AgentMessageDelta, AgentState } from '../../shared/types'

/**
 * Apply one streaming message delta to the newest state.
 *
 * Only the target message is replaced (or appended when the streaming row is brand new); every other
 * message keeps its previous object reference so the transcript memo skips it. Returns null when the
 * delta is stale or belongs to another chat - the caller then keeps the current state untouched.
 */
export const applyAgentMessageDelta = (state: AgentState, delta: AgentMessageDelta): AgentState | null => {
  const current = state.revision
  if (current !== undefined && delta.revision <= current) return null
  if (state.chatId !== delta.chatId) return null
  const index = state.messages.findIndex((message) => message.id === delta.message.id)
  const messages =
    index >= 0
      ? state.messages.map((message, at) => (at === index ? delta.message : message))
      : [...state.messages, delta.message]
  return { ...state, revision: delta.revision, messages }
}
