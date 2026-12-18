/**
 * Persisting a conversation's transcript and selected model, foreground or background.
 *
 * The pi session file owns the transcript; a live mapper's rows are written back to its record, and rows
 * appended directly (skill cards) are appended as standalone entries. A background chat has no shell
 * mirror, so it only updates its own record and never touches the foreground's.
 */
import type { BrowserNote } from '../shared/browser-note'
import type { AgentMessage } from '../shared/types'
import type { EngineSelection } from '../shared/engines'
import type { AsterPiEventMapper } from './pi/events'
import { appendRowsToFileSync, standaloneRowData } from './pi/chat-files'
import type { PiChatRecord } from './pi/chat-sessions'
import { adoptTranscript, appendMessage } from './session-owner'
import type { ChatRuntime } from './chat-runtime'

export interface ChatPersistHost {
  foreground(): ChatRuntime | null
  foregroundRuntime(): ChatRuntime
  isForeground(rt: ChatRuntime): boolean
  shell(): {
    chat: PiChatRecord | null
    transcript: AgentMessage[]
    selection: EngineSelection | null
    selectionProvisional: boolean
  }
  patchRuntimeChat(rt: ChatRuntime, patch: Partial<PiChatRecord>): void
}

function syncTranscriptIntoMapper(mapper: AsterPiEventMapper, transcript: readonly AgentMessage[]): void {
  for (const row of transcript) {
    const existing = mapper.rowById(row.id)
    if (existing === undefined) mapper.adoptRow(row)
    else if (existing !== row) mapper.patchRow(row.id, row)
  }
  adoptTranscript(mapper.rows)
}

export function createChatPersist(host: ChatPersistHost) {
  const persistChat = (): void => {
    if (host.foreground() === null && host.shell().chat !== null) host.foregroundRuntime()
    const rt = host.foreground()
    if (rt === null) return
    const shell = host.shell()
    const chat = shell.chat
    if (chat === null) return
    if (rt.live !== null && rt.live.chatId === chat.id) {
      syncTranscriptIntoMapper(rt.live.mapper, shell.transcript)
      chat.messages = rt.live.mapper.rows
      rt.live.record.messages = rt.live.mapper.rows
      rt.record = chat
    } else {
      // skill-write can attach a synchronous view of a chat that has no live session yet; persist any
      // rows it appended directly so a later open sees the card.
      const known = new Set(chat.messages.map((row) => row.id))
      const added = shell.transcript.filter((row) => !known.has(row.id))
      if (added.length > 0 && chat.manager === null) appendRowsToFileSync(chat, added)
      else if (added.length > 0 && chat.manager !== null && !chat.readOnly) {
        for (const row of added) chat.manager.appendCustomEntry('aster.row', standaloneRowData(row))
      }
      chat.messages = shell.transcript
      rt.record = chat
    }
    if (shell.selection && !shell.selectionProvisional) {
      const next: Partial<PiChatRecord> = {
        engineId: shell.selection.engineId,
        model: shell.selection.model,
        ...(shell.selection.effort ? { effort: shell.selection.effort } : {})
      }
      host.patchRuntimeChat(rt, next)
    }
  }

  const persistRuntimeChat = (rt: ChatRuntime): void => {
    if (host.isForeground(rt)) {
      persistChat()
      return
    }
    if (rt.live !== null) {
      rt.live.record.messages = rt.live.mapper.rows
      rt.record = rt.live.record
    }
  }

  const appendBrowserNote = (note: BrowserNote, emitState: () => void): void => {
    const chat = host.shell().chat
    if (chat === null || chat.readOnly === true) return
    const at = Date.now()
    const row: AgentMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      text: '',
      kind: 'browser-note',
      result: note,
      status: 'done',
      startedAt: at,
      endedAt: at
    }
    appendMessage(row)
    persistChat()
    emitState()
  }

  return { persistChat, persistRuntimeChat, appendBrowserNote }
}
