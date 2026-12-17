/**
 * One conversation's run state, whether or not it is the one on screen.
 *
 * Before #236 the agent process had a single run: one status, one queue, one abort controller, one live
 * pi session. Switching conversations was therefore refused while a reply was running. A conversation
 * that is not on screen now keeps its own runtime here, so a reply, a tool call, a queued message or a
 * Stop belongs to one chat and cannot touch another.
 *
 * This module is state and types only: the doors that mutate the shell and publish state stay in
 * `index.ts`, and the pure rules stay in their own modules.
 */
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { SkillStopReason } from '../shared/types'
import type { EngineFailure } from '../shared/engine-failure'
import type { EngineSelection } from '../shared/engines'
import type { QueueItem } from './message-queue'
import type { PiChatRecord } from './pi/chat-sessions'
import type { AsterPiEventMapper } from './pi/events'
import type { AsterPiSessionHandle } from './pi/session'

export interface LivePiSession {
  chatId: string
  record: PiChatRecord
  runtime: ModelRuntime
  handle: AsterPiSessionHandle
  mapper: AsterPiEventMapper
  toolSignature: string
  engineId: string
  model: string
}

export interface ChatRuntime {
  chatId: string
  record: PiChatRecord
  live: LivePiSession | null
  status: 'idle' | 'running' | 'error'
  queue: QueueItem[]
  generation: number
  generationToken: string
  abortController: AbortController | null
  currentRunSkill: string | null
  effortAdjusted: boolean
  runtimeError: string | undefined
  runtimeFailure: EngineFailure | undefined
  selection: EngineSelection | null
  selectionProvisional: boolean
  runStopReason: SkillStopReason | undefined
  /** Tool calls and aborts still in flight for this conversation, so Stop waits only for its own. */
  inflight: Map<string, Promise<unknown>>
}

export function createChatRuntime(record: PiChatRecord): ChatRuntime {
  return {
    chatId: record.id,
    record,
    live: null,
    status: 'idle',
    queue: [],
    generation: 0,
    generationToken: '0',
    abortController: null,
    currentRunSkill: null,
    effortAdjusted: false,
    runtimeError: undefined,
    runtimeFailure: undefined,
    selection: null,
    selectionProvisional: false,
    runStopReason: undefined,
    inflight: new Map()
  }
}
