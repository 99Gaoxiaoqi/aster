/**
 * Chat storage over pi's SessionManager JSONL files.
 *
 * Each chat is `<chatsDirectory>/<chatId>.jsonl`, written only by the agent process and read by the
 * main process through the pure shared projection. Legacy `.json` chats stay readable as read-only
 * records until the migration moves them; backups live under `legacy/` and are never listed. CLI
 * native session ids live in optional sidecars under `native-sessions/<chatId>.json`, so old chat
 * records need no new field and a missing sidecar simply means "start a fresh CLI session".
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SessionManager } from '@earendil-works/pi-coding-agent'
import type { AgentMessage, ChatSummary } from '../../shared/types'
import {
  piSessionBranchEntries,
  previewOfMessages,
  projectPiChatEntries,
  summarizeChatMessages,
  type PiSessionEntry,
  type PiSessionHeader
} from '../../shared/pi-chat-projection'
import { loadPiSdk } from './sdk'
import { migrateLegacyChats, readLegacyChatView, type LegacyMigrationResult } from './legacy-migration'

const CHAT_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/
const SESSION_VERSION = 3
const NATIVE_SESSION_VERSION = 1
const NATIVE_SESSIONS_DIRECTORY = 'native-sessions'

interface NativeSessionsFile {
  version?: number
  sessions?: Record<string, string>
}

export interface ChatSessionStoreOptions {
  directory: string
  cwd: string
  now?: () => number
}

export interface CreatePiChatOptions {
  id?: string
  engineId?: string
  model?: string
  effort?: string
}

export interface PiChatRecord {
  id: string
  filePath: string
  readOnly: boolean
  messages: AgentMessage[]
  summary: ChatSummary
  manager: SessionManager | null
  entries: PiSessionEntry[]
  leafId: string | null
  rowEntryIds: Map<string, string>
  engineId?: string
  model?: string
  effort?: string
}

export const isPiChatId = (id: string): boolean => CHAT_ID.test(id) && id !== '.' && id !== '..'

const isoAt = (ms: number): string => {
  try {
    return new Date(ms).toISOString()
  } catch {
    return new Date().toISOString()
  }
}

export class ChatSessionStore {
  readonly directory: string
  readonly cwd: string
  private readonly now: () => number

  constructor(options: ChatSessionStoreOptions) {
    this.directory = options.directory
    this.cwd = options.cwd
    this.now = options.now ?? Date.now
    mkdirSync(this.directory, { recursive: true })
  }

  private fileFor(id: string): string {
    return join(this.directory, `${id}.jsonl`)
  }

  private legacyFileFor(id: string): string {
    return join(this.directory, `${id}.json`)
  }

  private nativeSessionsFileFor(id: string): string {
    return join(this.directory, NATIVE_SESSIONS_DIRECTORY, `${id}.json`)
  }

  private readNativeSessions(id: string): Record<string, string> {
    try {
      const raw: unknown = JSON.parse(readFileSync(this.nativeSessionsFileFor(id), 'utf8'))
      if (raw === null || typeof raw !== 'object') return {}
      const sessions = (raw as NativeSessionsFile).sessions
      if (sessions === null || typeof sessions !== 'object') return {}
      const valid: Record<string, string> = {}
      for (const [engineId, sessionId] of Object.entries(sessions)) {
        if (typeof sessionId === 'string' && sessionId.length > 0) valid[engineId] = sessionId
      }
      return valid
    } catch {
      return {}
    }
  }

  private writeNativeSessions(id: string, sessions: Record<string, string>): void {
    const entries = Object.entries(sessions).filter(([, sessionId]) => sessionId.length > 0)
    if (entries.length === 0) {
      this.removeNativeSessionsFile(id)
      return
    }
    mkdirSync(join(this.directory, NATIVE_SESSIONS_DIRECTORY), { recursive: true })
    const body: NativeSessionsFile = { version: NATIVE_SESSION_VERSION, sessions: Object.fromEntries(entries) }
    writeFileSync(this.nativeSessionsFileFor(id), `${JSON.stringify(body)}\n`, { encoding: 'utf8', mode: 0o600 })
  }

  private removeNativeSessionsFile(id: string): void {
    try {
      unlinkSync(this.nativeSessionsFileFor(id))
    } catch {
      /* The sidecar is optional and already absent on a fresh or legacy chat. */
    }
  }

  private async loadLive(id: string): Promise<PiChatRecord | null> {
    if (!isPiChatId(id)) return null
    const filePath = this.fileFor(id)
    if (!existsSync(filePath)) return null
    let manager: SessionManager
    try {
      const sdk = await loadPiSdk()
      manager = sdk.SessionManager.open(filePath, this.directory, this.cwd)
    } catch {
      return null
    }
    const header = manager.getHeader() as unknown as PiSessionHeader | null
    const entries = manager.getEntries() as unknown as PiSessionEntry[]
    const leafId = manager.getLeafId()
    const updatedAt = statSync(filePath).mtimeMs
    const projection = projectPiChatEntries(entries, {
      ...(header === null ? {} : { header }),
      leafId,
      chatId: id,
      updatedAt,
    })
    return {
      id,
      filePath,
      readOnly: false,
      messages: projection.messages,
      summary: projection.summary,
      manager,
      entries,
      leafId,
      rowEntryIds: projection.rowEntryIds,
      ...(projection.engineId !== undefined ? { engineId: projection.engineId } : {}),
      ...(projection.model !== undefined ? { model: projection.model } : {}),
      ...(projection.effort !== undefined ? { effort: projection.effort } : {}),
    }
  }

  private async loadLegacy(id: string): Promise<PiChatRecord | null> {
    if (!isPiChatId(id)) return null
    const filePath = this.legacyFileFor(id)
    if (!existsSync(filePath)) return null
    const view = readLegacyChatView(filePath, id, this.now())
    if (view === null) return null
    const summary = summarizeChatMessages({
      id,
      name: view.name,
      createdAt: view.createdAt,
      updatedAt: view.updatedAt,
      messages: view.messages,
      readOnly: true,
    })
    return {
      id,
      filePath,
      readOnly: true,
      messages: view.messages,
      summary,
      manager: null,
      entries: [],
      leafId: null,
      rowEntryIds: new Map(),
      ...(view.engineId !== undefined ? { engineId: view.engineId } : {}),
      ...(view.model !== undefined ? { model: view.model } : {}),
      ...(view.effort !== undefined ? { effort: view.effort } : {}),
    }
  }

  async load(id: string): Promise<PiChatRecord | null> {
    if (!isPiChatId(id)) return null
    if (existsSync(this.fileFor(id))) {
      const live = await this.loadLive(id)
      if (live !== null) return live
    }
    return this.loadLegacy(id)
  }

  async open(id: string): Promise<PiChatRecord | null> {
    return this.load(id)
  }

  async list(): Promise<ChatSummary[]> {
    let files: string[] = []
    try {
      files = readdirSync(this.directory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && (entry.name.endsWith('.jsonl') || entry.name.endsWith('.json')))
        .map((entry) => entry.name)
    } catch {
      return []
    }
    const stems = new Map<string, { jsonl: boolean; json: boolean }>()
    for (const file of files) {
      const isJsonl = file.endsWith('.jsonl')
      const stem = isJsonl ? file.slice(0, -'.jsonl'.length) : file.slice(0, -'.json'.length)
      if (!isPiChatId(stem)) continue
      const current = stems.get(stem) ?? { jsonl: false, json: false }
      if (isJsonl) current.jsonl = true
      else current.json = true
      stems.set(stem, current)
    }
    const chats: ChatSummary[] = []
    for (const [id, kinds] of stems) {
      let record: PiChatRecord | null = null
      if (kinds.jsonl) record = await this.loadLive(id)
      if (record === null && kinds.json) record = await this.loadLegacy(id)
      if (record !== null) chats.push(record.summary)
    }
    return chats.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async latest(): Promise<PiChatRecord | null> {
    const first = (await this.list())[0]
    return first === undefined ? null : this.load(first.id)
  }

  async create(name = 'New chat', options: CreatePiChatOptions = {}): Promise<PiChatRecord> {
    const id = options.id ?? randomUUID()
    if (!isPiChatId(id)) throw new Error('Chat id is not valid.')
    const filePath = this.fileFor(id)
    if (existsSync(filePath) || existsSync(this.legacyFileFor(id))) throw new Error('A chat with that id already exists.')
    mkdirSync(this.directory, { recursive: true })
    this.removeNativeSessionsFile(id)
    const now = this.now()
    const timestamp = isoAt(now)
    const cleanName = name.trim().length > 0 ? name.trim() : 'New chat'
    const lines: string[] = [JSON.stringify({ type: 'session', version: SESSION_VERSION, id, timestamp, cwd: this.cwd })]
    let parentId: string | null = null
    let counter = 0
    const add = (type: string, fields: Record<string, unknown>): void => {
      const entryId = `e${String(++counter).padStart(8, '0')}`
      lines.push(JSON.stringify({ type, id: entryId, parentId, timestamp, ...fields }))
      parentId = entryId
    }
    add('session_info', { name: cleanName })
    const engineId = options.engineId?.trim()
    const model = options.model?.trim()
    if (engineId !== undefined && engineId.length > 0) add('model_change', { provider: engineId, modelId: model !== undefined && model.length > 0 ? model : 'unknown' })
    else if (model !== undefined && model.length > 0) add('model_change', { provider: 'aster-legacy', modelId: model })
    const effort = options.effort?.trim()
    if (effort !== undefined && effort.length > 0) add('thinking_level_change', { thinkingLevel: effort })
    writeFileSync(filePath, lines.join('\n') + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    const record = await this.load(id)
    if (record === null) throw new Error('The chat session could not be opened after creation.')
    return record
  }

  async rename(id: string, name: string): Promise<ChatSummary | null> {
    if (!isPiChatId(id)) return null
    if (!existsSync(this.fileFor(id))) return null
    const live = await this.loadLive(id)
    if (live === null || live.manager === null) return null
    const cleanName = name.trim().length > 0 ? name.trim() : 'New chat'
    live.manager.appendSessionInfo(cleanName)
    const reopened = await this.load(id)
    return reopened?.summary ?? null
  }

  delete(id: string): boolean {
    if (!isPiChatId(id)) return false
    this.removeNativeSessionsFile(id)
    const filePath = this.fileFor(id)
    if (!existsSync(filePath)) return false
    try {
      unlinkSync(filePath)
      return true
    } catch {
      return false
    }
  }

  /** The CLI's native session id saved for this chat and engine, if any. */
  nativeSession(id: string, engineId: string): string | undefined {
    if (!isPiChatId(id) || engineId.length === 0) return undefined
    if (!existsSync(this.fileFor(id))) return undefined
    return this.readNativeSessions(id)[engineId]
  }

  /** Persist a CLI session id after a successful turn; only live chat records are writable. */
  rememberNativeSession(id: string, engineId: string, sessionId: string): void {
    if (!isPiChatId(id) || engineId.length === 0 || sessionId.length === 0) return
    if (!existsSync(this.fileFor(id))) return
    const sessions = this.readNativeSessions(id)
    if (sessions[engineId] === sessionId) return
    sessions[engineId] = sessionId
    this.writeNativeSessions(id, sessions)
  }

  /** Forget one engine's CLI session for a chat, removing the sidecar when it becomes empty. */
  forgetNativeSession(id: string, engineId: string): void {
    if (!isPiChatId(id) || engineId.length === 0) return
    const sessions = this.readNativeSessions(id)
    if (!(engineId in sessions)) return
    delete sessions[engineId]
    this.writeNativeSessions(id, sessions)
  }

  /** Forget every CLI session for a chat; a replaced or deleted chat must not resume one. */
  forgetChatNativeSessions(id: string): void {
    if (!isPiChatId(id)) return
    this.removeNativeSessionsFile(id)
  }

  async branch(sourceId: string, messageId: string): Promise<PiChatRecord> {
    const source = await this.loadLive(sourceId)
    if (source === null || source.manager === null) throw new Error('The source chat is not writable.')
    const entryId = source.rowEntryIds.get(messageId)
    if (entryId === undefined) throw new Error('That message cannot be branched from.')
    const branchFile = source.manager.createBranchedSession(entryId)
    if (branchFile === undefined) throw new Error('The branch could not be created.')
    const newId = source.manager.getSessionId()
    if (!isPiChatId(newId)) throw new Error('The branch id is not valid.')
    const target = this.fileFor(newId)
    if (existsSync(target)) throw new Error('A chat with that branch id already exists.')
    renameSync(branchFile, target)
    const branch = await this.loadLive(newId)
    if (branch === null || branch.manager === null) throw new Error('The branch could not be opened.')
    branch.manager.appendSessionInfo(`${source.summary.name} · 分支`)
    const reopened = await this.load(newId)
    if (reopened === null) throw new Error('The branch could not be read after naming.')
    return reopened
  }

  async migrateLegacy(): Promise<LegacyMigrationResult> {
    return migrateLegacyChats({ chatsDirectory: this.directory, cwd: this.cwd, now: this.now })
  }

  /** Read a session's current branch entries without changing the file. */
  async entries(id: string): Promise<PiSessionEntry[]> {
    const record = await this.loadLive(id)
    if (record === null) return []
    return piSessionBranchEntries(record.entries, record.leafId)
  }

  /** The latest user/assistant preview, exposed for callers that already hold projected rows. */
  preview(messages: readonly AgentMessage[]): string | undefined {
    return previewOfMessages(messages)
  }
}
