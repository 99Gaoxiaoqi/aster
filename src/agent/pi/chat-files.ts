/**
 * Synchronous chat-file helpers used by the entry point's compatibility facade and skill cards.
 *
 * The live chat store is async and owned by `AgentSession`; these helpers only read a JSONL file for
 * `skill-write.ts` and append standalone `aster.row` cards when no live session exists.
 */
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentMessage } from '../../shared/types'
import { parsePiSessionJsonl, projectPiChatEntries, summarizeChatMessages } from '../../shared/pi-chat-projection'
import { readLegacyChatView } from './legacy-migration'
import { isPiChatId, type ChatSessionStore, type PiChatRecord } from './chat-sessions'

export const standaloneRowData = (row: AgentMessage): Record<string, unknown> => {
  const data: Record<string, unknown> = { rowId: row.id, role: row.role }
  if (row.kind !== undefined) data.kind = row.kind
  if (row.role === 'user') data.displayText = row.text
  else data.text = row.text
  if (row.result !== undefined) data.result = row.result
  if (row.toolName !== undefined) data.toolName = row.toolName
  if (row.args !== undefined) data.args = row.args
  if (row.details !== undefined) data.details = row.details
  if (row.status !== undefined) data.status = row.status
  data.startedAt = row.startedAt
  if (row.endedAt !== undefined) data.endedAt = row.endedAt
  if (row.references !== undefined) data.references = row.references
  if (row.skill !== undefined) data.skill = row.skill
  if (row.site !== undefined) data.site = row.site
  if (row.engineId !== undefined) data.engineId = row.engineId
  if (row.engineName !== undefined) data.engineName = row.engineName
  if (row.model !== undefined) data.model = row.model
  if (row.omitted !== undefined) data.omitted = row.omitted
  if (row.stopReason !== undefined) data.stopReason = row.stopReason
  return data
}

/** Append UI rows that skill-write added to a chat that has no live AgentSession yet. */
export function appendRowsToFileSync(record: PiChatRecord, rows: readonly AgentMessage[]): void {
  if (record.readOnly || !existsSync(record.filePath)) return
  let parentId: string | null = null
  try {
    const parsed = parsePiSessionJsonl(readFileSync(record.filePath, 'utf8'))
    parentId = parsed.entries.length === 0 ? null : parsed.entries[parsed.entries.length - 1]!.id
  } catch {
    return
  }
  const timestamp = new Date().toISOString()
  let counter = 0
  const lines: string[] = []
  for (const row of rows) {
    const id = `e${Date.now()}${String(++counter).padStart(4, '0')}`
    lines.push(JSON.stringify({
      type: 'custom',
      id,
      parentId,
      timestamp,
      customType: 'aster.row',
      data: standaloneRowData(row)
    }))
    parentId = id
  }
  if (lines.length > 0) appendFileSync(record.filePath, lines.join('\n') + '\n', 'utf8')
}

/** A synchronous read-only view for `skill-write.ts` (whose call sites stay unchanged). */
export function loadChatViewSync(store: ChatSessionStore | null, id: string): PiChatRecord | null {
  if (store === null || !isPiChatId(id)) return null
  const livePath = join(store.directory, `${id}.jsonl`)
  if (existsSync(livePath)) {
    try {
      const parsed = parsePiSessionJsonl(readFileSync(livePath, 'utf8'))
      const leafId = parsed.entries.length === 0 ? null : parsed.entries[parsed.entries.length - 1]!.id
      const updatedAt = statSync(livePath).mtimeMs
      const projection = projectPiChatEntries(parsed.entries, {
        ...(parsed.header === null ? {} : { header: parsed.header }),
        leafId,
        chatId: id,
        updatedAt
      })
      return {
        id,
        filePath: livePath,
        readOnly: false,
        messages: projection.messages,
        summary: projection.summary,
        manager: null,
        entries: parsed.entries,
        leafId,
        rowEntryIds: projection.rowEntryIds,
        ...(projection.engineId === undefined ? {} : { engineId: projection.engineId }),
        ...(projection.model === undefined ? {} : { model: projection.model }),
        ...(projection.effort === undefined ? {} : { effort: projection.effort })
      }
    } catch {
      return null
    }
  }
  const legacyPath = join(store.directory, `${id}.json`)
  if (!existsSync(legacyPath)) return null
  const view = readLegacyChatView(legacyPath, id, Date.now())
  if (view === null) return null
  const summary = summarizeChatMessages({
    id,
    name: view.name,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
    messages: view.messages,
    readOnly: true
  })
  return {
    id,
    filePath: legacyPath,
    readOnly: true,
    messages: view.messages,
    summary,
    manager: null,
    entries: [],
    leafId: null,
    rowEntryIds: new Map(),
    ...(view.engineId === undefined ? {} : { engineId: view.engineId }),
    ...(view.model === undefined ? {} : { model: view.model }),
    ...(view.effort === undefined ? {} : { effort: view.effort })
  }
}


/** A legacy chat that failed migration is visible but must never be renamed, branched or deleted. */
export function assertWritableChat(record: PiChatRecord | null): void {
  if (record?.readOnly === true) throw new Error('This chat is read-only.')
}

/** Return the open chat, creating an empty one if none is open yet. */
export async function ensureChatRecord(
  store: ChatSessionStore | null,
  open: () => PiChatRecord | null,
  setOpen: (record: PiChatRecord) => void
): Promise<PiChatRecord> {
  if (store === null) throw new Error('Chat storage is not configured.')
  const current = open()
  if (current !== null) return current
  const created = await store.create('New chat')
  setOpen(created)
  return created
}

/** The synchronous store face `skill-write.ts` uses; it only calls `.load(id)`. */
export function chatCompatibilityStore(store: ChatSessionStore | null): { directory: () => string; load: (id: string) => import('../chat-store').ChatRecord | null } {
  return {
    directory: () => store?.directory ?? '',
    load: (id: string) => loadChatViewSync(store, id) as unknown as import('../chat-store').ChatRecord | null
  }
}
