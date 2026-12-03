import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentMessage, ChatSummary } from '../shared/types'

export interface StoredToolCall {
  id: string
  name: string
  arguments: string
}

export type StoredWireMessage =
  | {
      role: 'user'
      content: string
      /**
       * Images the model is meant to look at, attached to this turn.
       *
       * Base64, kept beside the text rather than inside it, because the two providers want the same
       * bytes in different envelopes and neither wants them as a string in the message body.
       *
       * Not persisted: `ChatStore` drops this field before writing, so a screenshot does not quietly
       * turn a chat file into megabytes (see `strippedForStorage` in index.ts).
       */
      images?: ReadonlyArray<{ readonly mediaType: string; readonly data: string }>
    }
  | { role: 'assistant'; content: string; toolCalls?: StoredToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string }

export interface ChatRecord {
  version: 1
  id: string
  name: string
  createdAt: number
  updatedAt: number
  messages: AgentMessage[]
  wireHistory: StoredWireMessage[]
  /**
   * The runner this conversation last used, kept per chat rather than globally: two conversations may
   * legitimately run on different engines, and reopening a chat must restore the one it was using.
   * Empty strings mean "not chosen yet"; the agent fills the default on load.
   */
  engineId?: string
  model?: string
  /** The stored effort preference, not the level any single request was negotiated to. */
  effort?: string
}

const FILE_VERSION = 1

export class ChatStore {
  constructor(private readonly directory: string) {
    mkdirSync(this.directory, { recursive: true })
  }

  list(): ChatSummary[] {
    if (!existsSync(this.directory)) return []
    const chats: ChatSummary[] = []
    for (const entry of readdirSync(this.directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const record = this.load(entry.name.replace(/\.json$/, ''))
      if (!record) continue
      const last = record.messages.at(-1)
      chats.push({
        id: record.id,
        name: record.name,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        messageCount: record.messages.length,
        ...(last?.text ? { preview: last.text.slice(0, 220) } : {})
      })
    }
    return chats.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  latest(): ChatRecord | null {
    return this.list()[0] ? this.load(this.list()[0]!.id) : null
  }

  load(id: string): ChatRecord | null {
    if (!this.isId(id)) return null
    const file = this.file(id)
    if (!existsSync(file)) return null
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<ChatRecord>
      if (parsed.version !== FILE_VERSION || !this.isId(parsed.id) || typeof parsed.name !== 'string') return null
      return {
        version: FILE_VERSION,
        id: parsed.id,
        name: parsed.name,
        createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        wireHistory: Array.isArray(parsed.wireHistory) ? parsed.wireHistory : [],
        ...(typeof parsed.engineId === 'string' && parsed.engineId !== '' ? { engineId: parsed.engineId } : {}),
        ...(typeof parsed.model === 'string' && parsed.model !== '' ? { model: parsed.model } : {}),
        ...(typeof parsed.effort === 'string' && parsed.effort !== '' ? { effort: parsed.effort } : {})
      }
    } catch {
      return null
    }
  }

  create(name = 'New chat'): ChatRecord {
    const now = Date.now()
    const record: ChatRecord = {
      version: FILE_VERSION,
      id: crypto.randomUUID(),
      name,
      createdAt: now,
      updatedAt: now,
      messages: [],
      wireHistory: []
    }
    this.save(record)
    return record
  }

  save(record: ChatRecord): void {
    const normalized: ChatRecord = {
      ...record,
      version: FILE_VERSION,
      id: record.id,
      name: record.name || 'New chat',
      createdAt: record.createdAt,
      updatedAt: Date.now(),
      messages: record.messages,
      wireHistory: record.wireHistory
    }
    const temporary = `${this.file(normalized.id)}.${process.pid}.tmp`
    writeFileSync(temporary, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o600 })
    try {
      renameSync(temporary, this.file(normalized.id))
    } catch (error) {
      unlinkSync(temporary)
      throw error
    }
  }

  rename(id: string, name: string): ChatRecord | null {
    const record = this.load(id)
    if (!record) return null
    const updated = { ...record, name: name.trim() || 'New chat' }
    this.save(updated)
    return updated
  }

  delete(id: string): boolean {
    if (!this.isId(id)) return false
    const file = this.file(id)
    if (!existsSync(file)) return false
    unlinkSync(file)
    return true
  }

  private file(id: string): string {
    return join(this.directory, `${id}.json`)
  }

  private isId(id: unknown): id is string {
    return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  }
}
