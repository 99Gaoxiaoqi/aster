/**
 * The chat-list operations: new, open, rename, delete and branch.
 *
 * Moved out of the agent entry point when #236 made conversations independent: the entry point keeps the
 * RPC surface and the run loop, while this module owns the list transitions and their runtime handoff.
 * Every operation goes through the host's runtime doors so a background reply is never disposed or reset.
 */
import type { AgentState, EngineModelMap } from '../shared/types'
import type { EngineInfo, EngineSelection } from '../shared/engines'
import { newChatSelection } from '../shared/engines'
import { assertWritableChat } from './pi/chat-files'
import type { ChatSessionStore, PiChatRecord } from './pi/chat-sessions'
import { exclusiveConflict } from './session-owner'
import { stopWithin, type PendingWork } from './stop-timeout'
import type { ChatRuntime } from './chat-runtime'

export interface ChatActionsHost {
  store(): ChatSessionStore | null
  shell(): { chat: PiChatRecord | null; selectionRevision: number }
  ensureChat(): Promise<PiChatRecord>
  persistChat(): void
  storedPair(record: PiChatRecord): Partial<EngineSelection>
  defaultEngine(): string
  lastUsedModels(): EngineModelMap
  engineCatalog(): readonly EngineInfo[]
  selectForChat(record: PiChatRecord): void
  resetConversationScopedState(): void
  setIdle(why: string): void
  runtimeFor(record: PiChatRecord): ChatRuntime
  runtimeOf(id: string): ChatRuntime | undefined
  deleteRuntime(id: string): void
  foreground(): ChatRuntime | null
  adoptRuntime(rt: ChatRuntime): void
  setOpenChat(record: PiChatRecord): void
  patchRuntimeChat(rt: ChatRuntime, patch: Partial<PiChatRecord>): void
  patchForegroundChat(patch: Partial<PiChatRecord>): void
  endRun(rt: ChatRuntime): void
  abortActiveRun(rt: ChatRuntime): void
  writeStatus(rt: ChatRuntime, next: 'idle', why: string): void
  markStopped(rt: ChatRuntime): void
  disposeLive(rt: ChatRuntime): void
  forgetCliSessions(id: string): void
  emitState(): void
  currentState(): AgentState
}

export function createChatActions(host: ChatActionsHost) {
  const newChat = async (): Promise<AgentState> => {
    const store = host.store()
    const current = await host.ensureChat()
    host.persistChat()
    const inherited = host.storedPair(current)
    if (store === null) throw new Error('Chat storage is not configured.')
    const created = await store.create('New chat')
    host.setOpenChat(created)
    host.shell().selectionRevision++
    const start = newChatSelection(host.engineCatalog(), host.defaultEngine(), host.lastUsedModels(), inherited)
    if (start !== null) {
      const foreground = host.foreground()
      if (foreground !== null) host.patchRuntimeChat(foreground, start)
      const chat = host.shell().chat
      if (chat?.manager !== null && chat?.manager !== undefined && !chat.readOnly) {
        if (start.engineId !== undefined && start.model !== undefined) {
          chat.manager.appendModelChange(start.engineId, start.model)
          if (start.effort) chat.manager.appendThinkingLevelChange(start.effort)
        }
      }
    }
    host.selectForChat(host.shell().chat!)
    host.resetConversationScopedState()
    host.setIdle('newChat: nothing is running in a chat that has not spoken')
    host.emitState()
    return host.currentState()
  }

  const openChat = async (id: string): Promise<AgentState> => {
    const conflict = exclusiveConflict('switch-chat')
    if (conflict !== null) throw new Error(conflict)
    const store = host.store()
    if (store === null) throw new Error('Chat storage is not configured.')
    host.persistChat()
    const existing = host.runtimeOf(id)
    const loaded = existing?.record ?? await store.load(id)
    if (!loaded) throw new Error('That chat does not exist.')
    if (existing !== undefined) {
      host.adoptRuntime(existing)
      host.shell().selectionRevision++
      host.selectForChat(existing.record)
    } else {
      host.setOpenChat(loaded)
      host.shell().selectionRevision++
      host.selectForChat(loaded)
      host.resetConversationScopedState()
      host.setIdle('openChat: the loaded chat has its own status')
    }
    host.emitState()
    return host.currentState()
  }

  const renameChat = async (id: string, name: string): Promise<AgentState> => {
    const store = host.store()
    if (store === null) throw new Error('Chat storage is not configured.')
    const trimmed = name.trim()
    if (!trimmed) throw new Error('A chat name cannot be empty.')
    const rt = host.runtimeOf(id)
    const target = rt?.record ?? (host.shell().chat?.id === id ? host.shell().chat : await store.load(id))
    assertWritableChat(target)
    if (rt !== undefined) {
      host.patchRuntimeChat(rt, { summary: { ...rt.record.summary, name: trimmed } })
    } else if (host.shell().chat?.id === id) {
      host.patchForegroundChat({ summary: { ...host.shell().chat!.summary, name: trimmed } })
    }
    const renamed = await store.rename(id, trimmed)
    if (!renamed) throw new Error('That chat does not exist.')
    if (rt !== undefined) {
      host.patchRuntimeChat(rt, { summary: { ...rt.record.summary, name: renamed.name } })
    } else if (host.shell().chat?.id === id) {
      host.patchForegroundChat({ summary: { ...host.shell().chat!.summary, name: renamed.name } })
    }
    host.emitState()
    return host.currentState()
  }

  const deleteChat = async (id: string): Promise<AgentState> => {
    const store = host.store()
    if (store === null) throw new Error('Chat storage is not configured.')
    const rt = host.runtimeOf(id)
    const target = rt?.record ?? (host.shell().chat?.id === id ? host.shell().chat : await store.load(id))
    assertWritableChat(target)
    if (rt !== undefined) {
      if (rt.status === 'running') {
        host.endRun(rt)
        host.abortActiveRun(rt)
        host.writeStatus(rt, 'idle', 'deleteChat: the deleted chat is stopped')
        host.markStopped(rt)
        if (rt.inflight.size > 0) {
          await stopWithin([...rt.inflight].map(([name, work]): PendingWork => ({ name, work })))
        }
      }
      host.disposeLive(rt)
      host.deleteRuntime(id)
    }
    const wasForeground = host.shell().chat?.id === id
    store.delete(id)
    host.forgetCliSessions(id)
    if (wasForeground) {
      const remaining = await store.list()
      const first = remaining[0]
      const existing = first === undefined ? undefined : host.runtimeOf(first.id)
      const loaded = first === undefined ? null : existing?.record ?? await store.load(first.id)
      const replacement = loaded ?? (await store.create('New chat'))
      if (existing !== undefined) {
        host.adoptRuntime(existing)
        host.shell().selectionRevision++
        host.selectForChat(existing.record)
      } else {
        host.setOpenChat(replacement)
        host.shell().selectionRevision++
        host.selectForChat(replacement)
        host.resetConversationScopedState()
        host.setIdle('deleteChat: the replacement chat has not run anything')
      }
    }
    host.emitState()
    return host.currentState()
  }

  /**
   * Branch the open conversation at one of its replies. The pi session file is the transcript owner, so
   * `ChatSessionStore.branch` creates the branched session file at that entry; the source is untouched.
   */
  const branchChat = async (input: { messageId: string; chatId?: string }): Promise<AgentState> => {
    const store = host.store()
    if (store === null) throw new Error('Chat storage is not configured.')
    host.persistChat()
    const sourceId = input.chatId === undefined || input.chatId === host.shell().chat?.id ? undefined : input.chatId
    const source = sourceId === undefined
      ? host.shell().chat
      : host.runtimeOf(sourceId)?.record ?? await store.load(sourceId)
    if (!source) throw new Error('That chat does not exist.')
    assertWritableChat(source)
    const created = await store.branch(source.id, input.messageId)
    host.setOpenChat(created)
    host.shell().selectionRevision++
    host.selectForChat(created)
    host.resetConversationScopedState()
    host.setIdle('branchChat: the branch starts where the source left off')
    host.emitState()
    return host.currentState()
  }

  return { newChat, openChat, renameChat, deleteChat, branchChat }
}
