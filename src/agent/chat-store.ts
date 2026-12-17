/**
 * Legacy wire types still consumed by the direct/CLI runners, the bridges, and the legacy chat
 * migration. The JSON `ChatStore` class was removed in the pi AgentSession cutover; chat transcripts
 * now live in `src/agent/pi/chat-sessions.ts` as pi session JSONL files.
 */
import type { AgentMessage } from '../shared/types'

export interface StoredToolCall {
  id: string
  name: string
  arguments: string
}

export type StoredWireMessage =
  | {
      role: 'user'
      content: string
      /** Images the model is meant to look at, attached to this turn. Not persisted. */
      images?: ReadonlyArray<{ readonly mediaType: string; readonly data: string }>
    }
  | { role: 'assistant'; content: string; toolCalls?: StoredToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string }

/** Shape of a legacy `chats/<id>.json` record read by the migration. */
export interface ChatRecord {
  version: 1
  id: string
  name: string
  createdAt: number
  updatedAt: number
  messages: AgentMessage[]
  wireHistory: StoredWireMessage[]
  engineId?: string
  model?: string
  effort?: string
}
