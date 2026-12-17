/**
 * One-way, non-destructive migration from Aster's old `chats/*.json` records to pi JSONL sessions.
 *
 * The legacy file is validated by opening the generated session with pi's SessionManager and comparing
 * the projected rows and the model-visible wire history. Only then is the original moved to `legacy/`.
 * A file that does not validate is left in place and remains readable through the read-only compatibility
 * view; migration never deletes chat content.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SessionManager } from '@earendil-works/pi-coding-agent'
import type { AgentImage, AgentMessage } from '../../shared/types'
import {
  ASTER_ROW_CUSTOM_TYPE,
  parsePiSessionJsonl,
  piSessionBranchEntries,
  projectPiChatEntries,
  type PiSessionEntry,
  type PiSessionHeader
} from '../../shared/pi-chat-projection'
import type { ChatRecord, StoredWireMessage } from '../chat-store'
import { loadPiSdk } from './sdk'

export const LEGACY_SCREENSHOT_PLACEHOLDER = '[screenshot omitted after reload]'
export const LEGACY_MIGRATION_LOG = 'legacy-migration.log'
const LEGACY_ARGUMENTS_ERROR = 'legacy tool arguments were not valid JSON'
const CAPTURE_NOTICE = /^(The screenshot was shown to the user|You are looking at a screenshot of the tab:|screenshot shown to the user)/i
const SESSION_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/

export interface LegacyMigrationFailure {
  id: string
  reason: string
}

export interface LegacyMigrationResult {
  migrated: string[]
  failed: LegacyMigrationFailure[]
  skipped: string[]
  logFile: string
}

export interface LegacyMigrationOptions {
  chatsDirectory: string
  cwd: string
  now?: () => number
}

export interface LegacyChatView {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  messages: AgentMessage[]
  engineId?: string
  model?: string
  effort?: string
  readOnly: true
}

type RawRecord = Record<string, unknown>

const isRecord = (value: unknown): value is RawRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const isoAt = (ms: number, fallback: number): string => {
  const candidate = Number.isFinite(ms) ? ms : fallback
  try {
    return new Date(candidate).toISOString()
  } catch {
    return new Date(fallback).toISOString()
  }
}

const normalizeDataUrlValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(normalizeDataUrlValue)
  if (!isRecord(value)) return value
  const next: RawRecord = {}
  for (const [key, item] of Object.entries(value)) {
    next[key] = key === 'dataUrl' && typeof item === 'string' && item.length > 0 ? LEGACY_SCREENSHOT_PLACEHOLDER : normalizeDataUrlValue(item)
  }
  return next
}

const normalizeLegacyMessages = (messages: readonly AgentMessage[], fallbackNow: number): AgentMessage[] => {
  const normalized: AgentMessage[] = []
  for (const message of messages) {
    if (!isRecord(message)) continue
    if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'tool') continue
    if (typeof message.text !== 'string' || !isFiniteNumber(message.startedAt)) continue
    if (message.role === 'assistant' && message.kind === undefined && message.text.trim() === '' && message.status !== 'error') continue
    const next: AgentMessage = {
      ...message,
      role: message.role,
      text: message.text,
      startedAt: message.startedAt,
      ...(message.status === 'running' ? { status: 'stopped' as const, endedAt: message.endedAt ?? fallbackNow } : {}),
      ...(message.status === undefined && message.role !== 'user' ? { status: 'done' as const } : {}),
      ...('result' in message ? { result: normalizeDataUrlValue(message.result) } : {}),
      ...('details' in message ? { details: normalizeDataUrlValue(message.details) } : {}),
    }
    normalized.push(next)
  }
  return normalized
}

const normalizeLegacyWire = (wire: readonly StoredWireMessage[]): StoredWireMessage[] => {
  const normalized: StoredWireMessage[] = []
  for (const item of wire) {
    if (!isRecord(item) || typeof item.role !== 'string' || typeof item.content !== 'string') continue
    if (item.role === 'tool') {
      normalized.push({ role: 'tool', toolCallId: typeof item.toolCallId === 'string' ? item.toolCallId : '', content: item.content })
    } else if (item.role === 'assistant') {
      const toolCalls = Array.isArray(item.toolCalls)
        ? item.toolCalls
            .filter((call): call is { id: string; name: string; arguments: string } => isRecord(call) && typeof call.id === 'string' && typeof call.name === 'string' && typeof call.arguments === 'string')
            .map((call) => ({ id: call.id, name: call.name, arguments: call.arguments }))
        : undefined
      normalized.push({ role: 'assistant', content: item.content, ...(toolCalls === undefined ? {} : { toolCalls }) })
    } else if (item.role === 'user') {
      const images = Array.isArray(item.images)
        ? item.images
            .filter((image): image is { mediaType: string; data: string } => isRecord(image) && typeof image.mediaType === 'string' && typeof image.data === 'string')
            .map((image) => ({ mediaType: image.mediaType, data: image.data }))
        : undefined
      normalized.push({ role: 'user', content: item.content, ...(images === undefined ? {} : { images }) })
    }
  }
  return normalized
}

const isLegacyRecord = (value: unknown, expectedId: string): value is ChatRecord => {
  if (!isRecord(value)) return false
  return (
    value.version === 1 &&
    typeof value.id === 'string' &&
    value.id === expectedId &&
    typeof value.name === 'string' &&
    Array.isArray(value.messages) &&
    Array.isArray(value.wireHistory)
  )
}

export const readLegacyChatView = (filePath: string, id: string, fallbackNow = Date.now()): LegacyChatView | null => {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.name !== 'string' || !Array.isArray(raw.messages)) return null
  const messages = normalizeLegacyMessages(raw.messages as AgentMessage[], fallbackNow)
  return {
    id,
    name: raw.name.trim().length > 0 ? raw.name.trim() : 'New chat',
    createdAt: isFiniteNumber(raw.createdAt) ? raw.createdAt : fallbackNow,
    updatedAt: isFiniteNumber(raw.updatedAt) ? raw.updatedAt : fallbackNow,
    messages,
    ...(typeof raw.engineId === 'string' && raw.engineId.length > 0 ? { engineId: raw.engineId } : {}),
    ...(typeof raw.model === 'string' && raw.model.length > 0 ? { model: raw.model } : {}),
    ...(typeof raw.effort === 'string' && raw.effort.length > 0 ? { effort: raw.effort } : {}),
    readOnly: true,
  }
}

const isCaptureWire = (wire: StoredWireMessage): boolean => wire.role === 'user' && (CAPTURE_NOTICE.test(wire.content) || (wire.images?.length ?? 0) > 0)

interface ParsedArguments {
  value: Record<string, unknown>
  invalid: boolean
}

const parseArguments = (raw: string): ParsedArguments => {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed)) return { value: parsed, invalid: false }
  } catch {
    // Fall through to the invalid marker; the legacy runtime could not have sent this successfully either.
  }
  return { value: {}, invalid: true }
}

interface PiMessageEntry {
  type: 'message'
  id: string
  parentId: string | null
  timestamp: string
  message: RawRecord
}

type BuiltEntry = PiMessageEntry | { type: string; id: string; parentId: string | null; timestamp: string; [key: string]: unknown }

interface BuildContext {
  record: ChatRecord
  messages: AgentMessage[]
  wire: StoredWireMessage[]
  cwd: string
  fallbackNow: number
}

const rowData = (row: AgentMessage, attached: boolean): Record<string, unknown> => {
  const data: Record<string, unknown> = {
    rowId: row.id,
    role: row.role,
  }
  if (row.kind !== undefined) data.kind = row.kind
  if (!attached) {
    if (row.role === 'user') data.displayText = row.text
    else data.text = row.text
    if ('result' in row) data.result = row.result
    if (row.toolName !== undefined) data.toolName = row.toolName
    if ('args' in row && row.args !== undefined) data.args = row.args
    if ('details' in row && row.details !== undefined) data.details = row.details
  } else if (row.role === 'user') {
    data.displayText = row.text
  } else if (row.role === 'tool') {
    if (row.toolName !== undefined) data.toolName = row.toolName
    if ('args' in row && row.args !== undefined) data.args = row.args
    if (row.text.length > 0) data.text = row.text
  }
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

const userContent = (text: string, images: readonly AgentImage[] | undefined): string | unknown[] => {
  if (!images || images.length === 0) return text
  const blocks: unknown[] = []
  if (text.length > 0) blocks.push({ type: 'text', text })
  for (const image of images) blocks.push({ type: 'image', data: image.data, mimeType: image.mediaType })
  return blocks
}

const assistantBlocks = (text: string, toolCalls: readonly { id: string; name: string; arguments: string }[]): unknown[] => {
  const blocks: unknown[] = []
  if (text.length > 0) blocks.push({ type: 'text', text })
  for (const call of toolCalls) {
    const parsed = parseArguments(call.arguments)
    blocks.push({
      type: 'toolCall',
      id: call.id,
      name: call.name,
      arguments: parsed.value,
      ...(parsed.invalid ? { argumentsError: LEGACY_ARGUMENTS_ERROR } : {}),
    })
  }
  return blocks
}

const piUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }

const buildEntries = (context: BuildContext): { header: PiSessionHeader; entries: BuiltEntry[] } => {
  const { record, messages, wire, cwd, fallbackNow } = context
  const header: PiSessionHeader = {
    type: 'session',
    version: 3,
    id: record.id,
    timestamp: isoAt(record.createdAt, fallbackNow),
    cwd,
  }
  const entries: BuiltEntry[] = []
  let parentId: string | null = null
  let counter = 0
  const add = (type: string, timestampMs: number, fields: Record<string, unknown>): string => {
    const id = `e${String(++counter).padStart(8, '0')}`
    const entry: BuiltEntry = {
      type,
      id,
      parentId,
      timestamp: isoAt(timestampMs, fallbackNow),
      ...fields,
    }
    entries.push(entry)
    parentId = id
    return id
  }
  const addMeta = (row: AgentMessage, attached: boolean, timestampMs: number): void => {
    add('custom', timestampMs, { customType: ASTER_ROW_CUSTOM_TYPE, data: rowData(row, attached) })
  }
  const addMessage = (message: RawRecord, timestampMs: number): string => add('message', timestampMs, { message })
  const addStandalone = (row: AgentMessage, timestampMs: number): void => {
    add('custom', timestampMs, { customType: ASTER_ROW_CUSTOM_TYPE, data: rowData(row, false) })
  }

  const createdAt = isFiniteNumber(record.createdAt) ? record.createdAt : fallbackNow
  add('session_info', createdAt, { name: record.name.trim().length > 0 ? record.name.trim() : 'New chat' })
  const engineId = typeof record.engineId === 'string' && record.engineId.trim().length > 0 ? record.engineId.trim() : undefined
  const model = typeof record.model === 'string' && record.model.trim().length > 0 ? record.model.trim() : undefined
  if (engineId !== undefined || model !== undefined) add('model_change', createdAt, { provider: engineId ?? 'aster-legacy', modelId: model ?? 'unknown' })
  if (typeof record.effort === 'string' && record.effort.trim().length > 0) add('thinking_level_change', createdAt, { thinkingLevel: record.effort.trim() })

  const toolNames = new Map<string, string>()
  const rememberTools = (raw: StoredWireMessage | undefined): void => {
    if (raw?.role !== 'assistant' || !raw.toolCalls) return
    for (const call of raw.toolCalls) toolNames.set(call.id, call.name)
  }

  const appendAssistant = (raw: Extract<StoredWireMessage, { role: 'assistant' }>, oldRow: AgentMessage | undefined, timestampMs: number): string => {
    const calls = raw.toolCalls ?? []
    const toolCalls = calls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments }))
    let stopReason = calls.length > 0 ? 'toolUse' : 'stop'
    if (oldRow?.status === 'error') stopReason = 'error'
    else if (oldRow?.status === 'stopped') stopReason = 'aborted'
    const errorMessage = oldRow?.status === 'error' && raw.content.length === 0 && oldRow.text.length > 0 ? oldRow.text : undefined
    return addMessage(
      {
        role: 'assistant',
        content: assistantBlocks(raw.content, toolCalls),
        api: 'openai-completions',
        provider: engineId ?? 'aster-legacy',
        model: model ?? 'unknown',
        usage: piUsage,
        stopReason,
        ...(errorMessage === undefined ? {} : { errorMessage }),
        timestamp: timestampMs,
      },
      timestampMs,
    )
  }

  const appendTool = (
    raw: Extract<StoredWireMessage, { role: 'tool' }>,
    oldRow: AgentMessage,
    extraNotices: readonly string[],
    extraImages: readonly AgentImage[],
  ): string => {
    const blocks: unknown[] = []
    if (raw.content.length > 0 || (extraNotices.length === 0 && extraImages.length === 0)) blocks.push({ type: 'text', text: raw.content })
    for (const notice of extraNotices) {
      if (notice.length > 0 && notice !== raw.content) blocks.push({ type: 'text', text: notice })
    }
    for (const image of extraImages) blocks.push({ type: 'image', data: image.data, mimeType: image.mediaType })
    const toolName = oldRow.toolName ?? toolNames.get(raw.toolCallId) ?? 'tool'
    const timestampMs = oldRow.endedAt ?? oldRow.startedAt ?? fallbackNow
    return addMessage(
      {
        role: 'toolResult',
        toolCallId: raw.toolCallId,
        toolName,
        content: blocks,
        ...('result' in oldRow && oldRow.result !== undefined ? { details: oldRow.result } : {}),
        isError: oldRow.status === 'error',
        timestamp: timestampMs,
      },
      timestampMs,
    )
  }

  const appendRemainingWire = (raw: StoredWireMessage): void => {
    const timestampMs = fallbackNow
    if (raw.role === 'user') {
      addMessage({ role: 'user', content: raw.content, timestamp: timestampMs }, timestampMs)
    } else if (raw.role === 'assistant') {
      rememberTools(raw)
      appendAssistant(raw, undefined, timestampMs)
    } else {
      addMessage(
        {
          role: 'toolResult',
          toolCallId: raw.toolCallId,
          toolName: toolNames.get(raw.toolCallId) ?? 'tool',
          content: [{ type: 'text', text: raw.content }],
          isError: false,
          timestamp: timestampMs,
        },
        timestampMs,
      )
    }
  }

  let cursor = 0
  for (const row of messages) {
    if (row.kind !== undefined) {
      addStandalone(row, row.endedAt ?? row.startedAt ?? fallbackNow)
      continue
    }
    if (row.role === 'user') {
      const next = wire[cursor]
      let content = row.text
      let images: readonly AgentImage[] | undefined
      if (next?.role === 'user') {
        cursor += 1
        content = next.content
        images = next.images
      }
      const timestampMs = row.startedAt ?? fallbackNow
      addMessage({ role: 'user', content: userContent(content, images), timestamp: timestampMs }, timestampMs)
      addMeta(row, true, row.endedAt ?? timestampMs)
      continue
    }
    if (row.role === 'assistant') {
      const next = wire[cursor]
      if (next?.role === 'assistant') {
        cursor += 1
        rememberTools(next)
        const timestampMs = row.startedAt ?? fallbackNow
        appendAssistant(next, row, timestampMs)
        addMeta(row, true, row.endedAt ?? timestampMs)
      } else {
        addStandalone(row, row.endedAt ?? row.startedAt ?? fallbackNow)
      }
      continue
    }
    if (row.role === 'tool') {
      if (wire[cursor]?.role === 'assistant') {
        const assistantWire = wire[cursor] as Extract<StoredWireMessage, { role: 'assistant' }>
        cursor += 1
        rememberTools(assistantWire)
        appendAssistant(assistantWire, undefined, row.startedAt ?? fallbackNow)
      }
      const next = wire[cursor]
      if (next?.role !== 'tool') {
        addStandalone(row, row.endedAt ?? row.startedAt ?? fallbackNow)
        continue
      }
      cursor += 1
      const extraNotices: string[] = []
      const extraImages: AgentImage[] = []
      while (cursor < wire.length && isCaptureWire(wire[cursor]!)) {
        const capture = wire[cursor] as Extract<StoredWireMessage, { role: 'user' }>
        cursor += 1
        if (capture.content.length > 0) extraNotices.push(capture.content)
        if (capture.images) extraImages.push(...capture.images.map((image) => ({ mediaType: image.mediaType, data: image.data })))
      }
      const timestampMs = row.startedAt ?? fallbackNow
      appendTool(next, row, extraNotices, extraImages)
      addMeta(row, true, row.endedAt ?? timestampMs)
    }
  }
  while (cursor < wire.length) appendRemainingWire(wire[cursor++]!)

  return { header, entries }
}

const stableValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stableValue)
  if (!isRecord(value)) return value
  const sorted: RawRecord = {}
  for (const key of Object.keys(value).sort()) sorted[key] = stableValue(value[key])
  return sorted
}

const comparableMessage = (row: AgentMessage): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  const fields: (keyof AgentMessage)[] = [
    'id',
    'role',
    'text',
    'toolName',
    'args',
    'result',
    'details',
    'status',
    'startedAt',
    'endedAt',
    'kind',
    'engineId',
    'engineName',
    'model',
    'omitted',
    'references',
    'skill',
    'stopReason',
    'site',
  ]
  for (const field of fields) {
    const value = row[field]
    if (value !== undefined) out[field] = normalizeDataUrlValue(stableValue(value))
  }
  return out
}

const messagesRoundTrip = (expected: readonly AgentMessage[], actual: readonly AgentMessage[]): boolean => {
  if (expected.length !== actual.length) return false
  for (let index = 0; index < expected.length; index += 1) {
    const left = JSON.stringify(comparableMessage(expected[index]!))
    const right = JSON.stringify(comparableMessage(actual[index]!))
    if (left !== right) return false
  }
  return true
}

type WireFingerprint =
  | { role: 'user'; text: string; images: number }
  | { role: 'assistant'; text: string; toolCalls: { id: string; name: string; arguments: unknown }[] }
  | { role: 'tool'; toolCallId: string; text: string; images: number }

const legacyWireFingerprint = (wire: readonly StoredWireMessage[]): WireFingerprint[] => {
  const out: WireFingerprint[] = []
  let index = 0
  while (index < wire.length) {
    const item = wire[index]!
    index += 1
    if (item.role === 'user') {
      out.push({ role: 'user', text: item.content, images: item.images?.length ?? 0 })
    } else if (item.role === 'assistant') {
      out.push({
        role: 'assistant',
        text: item.content,
        toolCalls: (item.toolCalls ?? []).map((call) => {
          const parsed = parseArguments(call.arguments)
          return { id: call.id, name: call.name, arguments: parsed.invalid ? { invalid: true } : parsed.value }
        }),
      })
    } else {
      const notices: string[] = []
      let images = 0
      while (index < wire.length && isCaptureWire(wire[index]!)) {
        const capture = wire[index] as Extract<StoredWireMessage, { role: 'user' }>
        index += 1
        if (capture.content.length > 0 && capture.content !== item.content) notices.push(capture.content)
        images += capture.images?.length ?? 0
      }
      out.push({ role: 'tool', toolCallId: item.toolCallId, text: [item.content, ...notices].filter((text) => text.length > 0).join('\n'), images })
    }
  }
  return out
}

const piWireFingerprint = (entries: readonly PiSessionEntry[], leafId: string | null): WireFingerprint[] => {
  const out: WireFingerprint[] = []
  const path = piSessionBranchEntries(entries, leafId)
  for (const entry of path) {
    if (entry.type !== 'message' || !isRecord(entry.message)) continue
    const message = entry.message
    if (message.role === 'user') {
      const content = message.content
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string').map((block) => (block as { text: string }).text).join('') : ''
      const images = Array.isArray(content) ? content.filter((block) => isRecord(block) && block.type === 'image').length : 0
      out.push({ role: 'user', text, images })
    } else if (message.role === 'assistant') {
      const content = Array.isArray(message.content) ? message.content : []
      const text = content.filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string').map((block) => (block as { text: string }).text).join('')
      const toolCalls = content
        .filter((block) => isRecord(block) && block.type === 'toolCall' && typeof block.id === 'string' && typeof block.name === 'string')
        .map((block) => ({
          id: block.id as string,
          name: block.name as string,
          arguments: typeof block.argumentsError === 'string' ? { invalid: true } : block.arguments,
        }))
      out.push({ role: 'assistant', text, toolCalls })
    } else if (message.role === 'toolResult') {
      const content = Array.isArray(message.content) ? message.content : []
      const text = content.filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string' && block.text.length > 0).map((block) => (block as { text: string }).text).join('\n')
      const images = content.filter((block) => isRecord(block) && block.type === 'image').length
      out.push({ role: 'tool', toolCallId: typeof message.toolCallId === 'string' ? message.toolCallId : '', text, images })
    }
  }
  return out
}

const validateMigrated = async (
  tempPath: string,
  cwd: string,
  chatsDirectory: string,
  record: ChatRecord,
  expectedMessages: readonly AgentMessage[],
  expectedWire: readonly StoredWireMessage[],
): Promise<void> => {
  const text = readFileSync(tempPath, 'utf8')
  if (parsePiSessionJsonl(text).malformedLines > 0) throw new Error('migrated session contains an unreadable line')
  const sdk = await loadPiSdk()
  let manager: SessionManager
  try {
    manager = sdk.SessionManager.open(tempPath, chatsDirectory, cwd)
  } catch {
    throw new Error('pi could not open the migrated session')
  }
  const header = manager.getHeader() as unknown as PiSessionHeader | null
  const entries = manager.getEntries() as unknown as PiSessionEntry[]
  const projection = projectPiChatEntries(entries, {
    ...(header === null ? {} : { header }),
    leafId: manager.getLeafId(),
    chatId: record.id,
    updatedAt: isFiniteNumber(record.updatedAt) ? record.updatedAt : Date.now(),
  })
  if (!messagesRoundTrip(expectedMessages, projection.messages)) throw new Error('migrated messages did not match the legacy transcript')
  if (JSON.stringify(legacyWireFingerprint(expectedWire)) !== JSON.stringify(piWireFingerprint(entries, manager.getLeafId()))) {
    throw new Error('migrated model history did not match the legacy wire')
  }
}

const migrateOne = async (
  record: ChatRecord,
  paths: { jsonPath: string; finalPath: string; backupPath: string; chatsDirectory: string; cwd: string; fallbackNow: number },
): Promise<void> => {
  const messages = normalizeLegacyMessages(record.messages, paths.fallbackNow)
  const wire = normalizeLegacyWire(record.wireHistory)
  const built = buildEntries({ record: { ...record, messages }, messages, wire, cwd: paths.cwd, fallbackNow: paths.fallbackNow })
  const text = [JSON.stringify(built.header), ...built.entries.map((entry) => JSON.stringify(entry))].join('\n') + '\n'
  const tempPath = join(paths.chatsDirectory, `.${record.id}.jsonl.migrate-${process.pid}-${randomUUID()}.tmp`)
  writeFileSync(tempPath, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  try {
    await validateMigrated(tempPath, paths.cwd, paths.chatsDirectory, record, messages, wire)
    if (existsSync(paths.finalPath)) throw new Error('a session file appeared during migration')
    renameSync(tempPath, paths.finalPath)
    try {
      const when = new Date(isFiniteNumber(record.updatedAt) ? record.updatedAt : paths.fallbackNow)
      utimesSync(paths.finalPath, when, when)
    } catch {
      // File timing is metadata; the header and entries remain authoritative.
    }
    try {
      renameSync(paths.jsonPath, paths.backupPath)
    } catch {
      try {
        rmSync(paths.finalPath, { force: true })
      } catch {
        // The original is still present, so leaving the generated file is also non-destructive.
      }
      throw new Error('legacy chat could not be moved to the backup folder')
    }
  } finally {
    try {
      rmSync(tempPath, { force: true })
    } catch {
      // Best-effort cleanup of the temporary file.
    }
  }
}

const recordSummary = (value: unknown, id: string): value is ChatRecord => isLegacyRecord(value, id)

export const migrateLegacyChats = async (options: LegacyMigrationOptions): Promise<LegacyMigrationResult> => {
  const { chatsDirectory, cwd } = options
  const now = options.now ?? Date.now
  mkdirSync(chatsDirectory, { recursive: true })
  const legacyDirectory = join(chatsDirectory, 'legacy')
  const logFile = join(chatsDirectory, LEGACY_MIGRATION_LOG)
  const migrated: string[] = []
  const failed: LegacyMigrationFailure[] = []
  const skipped: string[] = []

  let files: string[] = []
  try {
    files = readdirSync(chatsDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort()
  } catch {
    files = []
  }

  for (const file of files) {
    const id = basename(file, '.json')
    const jsonPath = join(chatsDirectory, file)
    const finalPath = join(chatsDirectory, `${id}.jsonl`)
    const backupPath = join(legacyDirectory, file)
    if (existsSync(finalPath) || existsSync(backupPath)) {
      skipped.push(id)
      continue
    }
    if (!SESSION_ID.test(id)) {
      failed.push({ id, reason: 'legacy chat id is not a valid session id' })
      continue
    }
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(jsonPath, 'utf8'))
    } catch {
      failed.push({ id, reason: 'legacy file is not valid JSON' })
      continue
    }
    if (!recordSummary(raw, id)) {
      failed.push({ id, reason: 'legacy record has an unsupported shape' })
      continue
    }
    try {
      mkdirSync(legacyDirectory, { recursive: true })
      await migrateOne(raw, { jsonPath, finalPath, backupPath, chatsDirectory, cwd, fallbackNow: now() })
      migrated.push(id)
    } catch (error) {
      failed.push({ id, reason: error instanceof Error ? error.message : 'legacy chat could not be migrated' })
    }
  }

  if (migrated.length > 0 || failed.length > 0) {
    const line = JSON.stringify({
      at: new Date(now()).toISOString(),
      migrated: migrated.length,
      failed: failed.length,
      skipped: skipped.length,
      failures: failed.map((item) => ({ id: item.id, reason: item.reason })),
    })
    appendFileSync(logFile, line + '\n', 'utf8')
  }
  return { migrated, failed, skipped, logFile }
}
