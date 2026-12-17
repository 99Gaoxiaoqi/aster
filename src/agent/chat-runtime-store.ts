/**
 * The runtime registry and its shell mirrors, kept out of the agent entry point.
 *
 * The entry point owns the foreground mirror (`session`), the storage wiring and the RPC surface. This
 * module owns the per-chat runtime map and the small writers that keep one runtime and the shell mirror
 * in step. It takes the shell as an argument instead of importing it, so the shell keeps exactly its
 * four pinned importers.
 */
import type { AgentMessage, AgentRunStatus } from '../shared/types'
import type { EngineFailure } from '../shared/engine-failure'
import type { EngineSelection } from '../shared/engines'
import type { QueueItem } from './message-queue'
import type { PiChatRecord } from './pi/chat-sessions'
import type { ChatRuntime } from './chat-runtime'
import { createChatRuntime } from './chat-runtime'
import {
  adoptRunStopReason,
  adoptStatus,
  attachChat,
  patchChat,
  setStatus,
  transitionStatus
} from './session-owner'
import { setRuntimeError, setRuntimeFailureValue } from './runtime-error'

export interface RuntimeShell {
  chat: PiChatRecord | null
  transcript: AgentMessage[]
  queue: QueueItem[]
  selection: EngineSelection | null
  selectionProvisional: boolean
  status: AgentRunStatus
  runtimeError: string | undefined
  runtimeFailure: EngineFailure | undefined
  generation: number
  generationToken: string
}

export interface RuntimeStoreHost {
  session: RuntimeShell
  runtimes: Map<string, ChatRuntime>
  foreground: () => ChatRuntime | null
  setForeground: (rt: ChatRuntime | null) => void
  setEffortAdjusted: (adjusted: boolean) => void
  setCurrentRunSkill: (skill: string | null) => void
}

export function createRuntimeStore(host: RuntimeStoreHost) {
  const { session } = host

  const isForeground = (rt: ChatRuntime): boolean => {
    const current = host.foreground()
    return current !== null && current.chatId === rt.chatId
  }

  /** The runtime for one chat, created once and reused while the chat is in memory. */
  const runtimeFor = (record: PiChatRecord): ChatRuntime => {
    const existing = host.runtimes.get(record.id)
    if (existing !== undefined) return existing
    const rt = createChatRuntime(record)
    host.runtimes.set(rt.chatId, rt)
    return rt
  }

  const foregroundRuntime = (): ChatRuntime => {
    const current = host.foreground()
    if (current !== null) return current
    if (session.chat === null) throw new Error('No chat is open.')
    const rt = runtimeFor(session.chat)
    rt.record = session.chat
    host.setForeground(rt)
    return rt
  }

  const writeStatus = (rt: ChatRuntime, next: ChatRuntime['status'], why: string): void => {
    if (isForeground(rt)) {
      setStatus(next, why)
      rt.status = session.status as ChatRuntime['status']
      return
    }
    rt.status = transitionStatus(rt.status, next, why)
  }

  const writeQueue = (rt: ChatRuntime, items: ChatRuntime['queue']): void => {
    rt.queue = items
    if (isForeground(rt)) session.queue = items
  }

  const writeRuntimeError = (rt: ChatRuntime, next: string | undefined): void => {
    rt.runtimeError = next
    rt.runtimeFailure = undefined
    if (isForeground(rt)) setRuntimeError(next)
  }

  const writeRuntimeFailure = (rt: ChatRuntime, message: string, failure: ChatRuntime['runtimeFailure']): void => {
    rt.runtimeError = message
    rt.runtimeFailure = failure
    if (isForeground(rt)) setRuntimeFailureValue(message, failure)
  }

  const writeEffortAdjusted = (rt: ChatRuntime, adjusted: boolean): void => {
    rt.effortAdjusted = adjusted
    if (isForeground(rt)) host.setEffortAdjusted(adjusted)
  }

  const writeCurrentRunSkill = (rt: ChatRuntime, skill: string | null): void => {
    rt.currentRunSkill = skill
    if (isForeground(rt)) host.setCurrentRunSkill(skill)
  }

  const writeAbortController = (rt: ChatRuntime, controller: AbortController | null): void => {
    rt.abortController = controller
  }

  /** Make a runtime the conversation on screen, copying its state into the shell mirrors. */
  const adoptRuntime = (rt: ChatRuntime): void => {
    host.setForeground(rt)
    attachChat(rt.record)
    rt.record = session.chat ?? rt.record
    session.queue = rt.queue
    adoptStatus(rt.status, 'adoptRuntime: the open chat has its own status')
    adoptRunStopReason(rt.runStopReason)
    if (rt.runtimeError === undefined) setRuntimeError(undefined)
    else setRuntimeFailureValue(rt.runtimeError, rt.runtimeFailure)
    session.selection = rt.selection
    session.selectionProvisional = rt.selectionProvisional
    session.generationToken = rt.generationToken
    host.setEffortAdjusted(rt.effortAdjusted)
    host.setCurrentRunSkill(rt.currentRunSkill)
  }

  /** One chat's fields; the shell's copy for the foreground and the runtime's copy stay in step. */
  const patchRuntimeChat = (rt: ChatRuntime, patch: Partial<PiChatRecord>): void => {
    if (isForeground(rt)) {
      patchChat(patch)
      rt.record = session.chat ?? rt.record
      if (rt.live !== null) rt.live.record = rt.record
      return
    }
    const next = { ...rt.record, ...patch }
    for (const key of Object.keys(patch) as Array<keyof PiChatRecord>) {
      if (patch[key] === undefined) delete next[key]
    }
    rt.record = next
    if (rt.live !== null) rt.live.record = next
  }

  const disposeLive = (rt: ChatRuntime): void => {
    if (rt.live === null) return
    const handle = rt.live.handle
    rt.live = null
    try {
      handle.dispose()
    } catch {
      // Disposal is best-effort; the session file is already on disk.
    }
  }

  const disposeAllRuntimes = (): void => {
    for (const rt of host.runtimes.values()) disposeLive(rt)
    host.runtimes.clear()
    host.setForeground(null)
  }

  /** Make `record` the open chat without touching any other conversation's live session. */
  const setOpenChat = (record: PiChatRecord | null): void => {
    if (record === null) {
      host.setForeground(null)
      attachChat(null)
      return
    }
    const rt = runtimeFor(record)
    rt.record = record
    adoptRuntime(rt)
  }

  return {
    isForeground,
    runtimeFor,
    foregroundRuntime,
    writeStatus,
    writeQueue,
    writeRuntimeError,
    writeRuntimeFailure,
    writeEffortAdjusted,
    writeCurrentRunSkill,
    writeAbortController,
    adoptRuntime,
    patchRuntimeChat,
    disposeLive,
    disposeAllRuntimes,
    setOpenChat
  }
}
