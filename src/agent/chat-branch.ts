/**
 * Branching a conversation from a reply.
 *
 * The new chat is the old one *as it stood* at that reply: the transcript up to and including it, and
 * the model-facing history up to the same turn. The original is untouched - a branch is a copy, not a
 * move - which is what makes "try the other answer" safe to do twice.
 *
 * The transcript and the wire history are not the same list. A run that used tools appends:
 *
 *   transcript: user, assistant, tool, tool, assistant
 *   wire:       user, assistant(+toolCalls), tool, tool, assistant
 *
 * and a screenshot's bytes add a second user entry to the wire with no transcript message of its own.
 * Slicing both at the same index would therefore cut the wire mid-turn and hand the model a refuted
 * tool call. So the two lists are paired message by message: each transcript turn advances the wire by
 * exactly the entries that turn produced. Anything that does not pair (a stopped reply whose wire
 * entry was never written) leaves the wire where it was, and the clamp at the end keeps a damaged file
 * from cutting past its own history.
 */
import type { AgentMessage } from '../shared/types'
import type { StoredWireMessage } from './chat-store'

export interface BranchCut {
  readonly messages: AgentMessage[]
  /** The wire history that produced those messages, and no more. */
  readonly wireHistory: StoredWireMessage[]
}

/** Transcript entries that exist only on screen: a divider or a card is not part of the model's history. */
const onScreenOnly = (message: AgentMessage): boolean =>
  message.kind === 'engine-switch' || message.kind === 'skill-question' || message.kind === 'skill-saved'

/**
 * The wire history that belongs to the transcript through `index`, inclusive.
 *
 * Exported for the test that pins the pairing rules; the branch itself reads it through `branchCut`.
 */
export const wireLengthThrough = (
  messages: readonly AgentMessage[],
  wire: readonly StoredWireMessage[],
  index: number
): number => {
  let cursor = 0
  for (let position = 0; position <= index; position += 1) {
    const message = messages[position]
    if (message === undefined || onScreenOnly(message)) continue
    if (message.role === 'user') {
      if (wire[cursor]?.role === 'user') cursor += 1
      continue
    }
    if (message.role === 'assistant') {
      if (wire[cursor]?.role === 'assistant') cursor += 1
      continue
    }
    if (wire[cursor]?.role === 'tool') {
      cursor += 1
      // A capture's image is a second user entry with no transcript message; it belongs to the tool
      // result just before it. A user turn never follows a tool entry directly, so this cannot swallow
      // the next question.
      const after = wire[cursor]
      if (after?.role === 'user' && after.images !== undefined) cursor += 1
    }
  }
  return Math.min(cursor, wire.length)
}

/**
 * The cut for a branch at `messageId`, or null when that message is not in this conversation or is not
 * a turn (a divider or a skill card has no history of its own to branch from).
 */
export const branchCut = (
  messages: readonly AgentMessage[],
  wire: readonly StoredWireMessage[],
  messageId: string
): BranchCut | null => {
  const index = messages.findIndex((message) => message.id === messageId)
  if (index < 0) return null
  const target = messages[index]
  if (target === undefined || onScreenOnly(target)) return null
  return {
    messages: messages.slice(0, index + 1),
    wireHistory: wire.slice(0, wireLengthThrough(messages, wire, index))
  }
}
