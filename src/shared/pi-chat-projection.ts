/**
 * Pure projection from pi's session JSONL entries to Aster's existing message shapes.
 *
 * This file is shared by the main process and the agent. Kept free of runtime SDK imports so both
 * sides can validate and display a session file with the same rules.
 */
import type { AgentImage, AgentMessage, AgentMessageStatus, AgentReference, ChatSummary, SkillStopReason } from './types'

export const ASTER_ROW_CUSTOM_TYPE = 'aster.row'

export interface AsterRowData {
  rowId: string
  role?: AgentMessage['role']
  kind?: AgentMessage['kind']
  displayText?: string
  text?: string
  toolName?: string
  args?: unknown
  result?: unknown
  details?: unknown
  status?: AgentMessageStatus
  startedAt?: number
  endedAt?: number
  references?: AgentReference[]
  skill?: string
  site?: string
  imageCount?: number
  engineId?: string
  engineName?: string
  model?: string
  omitted?: number
  stopReason?: SkillStopReason
}

export interface PiSessionHeader {
  type: 'session'
  version: number
  id: string
  timestamp: string
  cwd?: string
  parentSession?: string
}

export interface PiSessionEntry {
  type: string
  id: string
  parentId: string | null
  timestamp?: string
  customType?: string
  data?: unknown
  name?: string
  provider?: string
  modelId?: string
  thinkingLevel?: string
  message?: unknown
  [key: string]: unknown
}

type JsonRecord = Record<string, unknown>

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const isAgentStatus = (value: unknown): value is AgentMessageStatus =>
  value === 'running' || value === 'done' || value === 'error' || value === 'stopped'

const isMessageRole = (value: unknown): value is AgentMessage['role'] =>
  value === 'user' || value === 'assistant' || value === 'tool'

const isStopReason = (value: unknown): value is SkillStopReason =>
  value === 'user' || value === 'skill-removed' || value === 'skill-removed-requested' || value === 'skill-removed-inconsistent'

const timestampMs = (value: unknown): number | undefined => {
  if (isFiniteNumber(value)) return value
  if (typeof value !== 'string' || value.length === 0) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const textFromContent = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('')
}

const OMITTED_IMAGE_DATA = '[image omitted after reload]'

const imagesFromContent = (content: unknown): AgentImage[] => {
  if (!Array.isArray(content)) return []
  const images: AgentImage[] = []
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'image') continue
    if (typeof block.data !== 'string' || typeof block.mimeType !== 'string') continue
    if (block.data === OMITTED_IMAGE_DATA) continue
    images.push({ data: block.data, mediaType: block.mimeType })
  }
  return images
}

const referencesFrom = (value: unknown): AgentReference[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const references: AgentReference[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.title !== 'string' || typeof item.url !== 'string') continue
    references.push({
      title: item.title,
      url: item.url,
      ...(isFiniteNumber(item.tabId) ? { tabId: item.tabId } : {}),
    })
  }
  return references.length > 0 ? references : undefined
}

const optionalString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

export const asterRowDataFromJson = (value: unknown): AsterRowData | undefined => {
  if (!isRecord(value) || typeof value.rowId !== 'string' || value.rowId.length === 0) return undefined
  const data: AsterRowData = { rowId: value.rowId }
  if (isMessageRole(value.role)) data.role = value.role
  if (typeof value.kind === 'string') data.kind = value.kind as AgentMessage['kind']
  const displayText = optionalString(value.displayText)
  if (displayText !== undefined) data.displayText = displayText
  const text = optionalString(value.text)
  if (text !== undefined) data.text = text
  const toolName = optionalString(value.toolName)
  if (toolName !== undefined) data.toolName = toolName
  if ('args' in value) data.args = value.args
  if ('result' in value) data.result = value.result
  if ('details' in value) data.details = value.details
  if (isAgentStatus(value.status)) data.status = value.status
  if (isFiniteNumber(value.startedAt)) data.startedAt = value.startedAt
  if (isFiniteNumber(value.endedAt)) data.endedAt = value.endedAt
  const references = referencesFrom(value.references)
  if (references) data.references = references
  const skill = optionalString(value.skill)
  if (skill !== undefined) data.skill = skill
  const site = optionalString(value.site)
  if (site !== undefined) data.site = site
  if (isFiniteNumber(value.imageCount)) data.imageCount = value.imageCount
  const engineId = optionalString(value.engineId)
  if (engineId !== undefined) data.engineId = engineId
  const engineName = optionalString(value.engineName)
  if (engineName !== undefined) data.engineName = engineName
  const model = optionalString(value.model)
  if (model !== undefined) data.model = model
  if (isFiniteNumber(value.omitted)) data.omitted = value.omitted
  if (isStopReason(value.stopReason)) data.stopReason = value.stopReason
  return data
}

export const parsePiSessionJsonl = (text: string): { header: PiSessionHeader | null; entries: PiSessionEntry[]; malformedLines: number } => {
  let header: PiSessionHeader | null = null
  const entries: PiSessionEntry[] = []
  let malformedLines = 0
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      malformedLines += 1
      continue
    }
    if (!isRecord(raw) || typeof raw.type !== 'string') {
      malformedLines += 1
      continue
    }
    if (raw.type === 'session') {
      if (header === null && typeof raw.id === 'string' && typeof raw.timestamp === 'string') {
        header = {
          type: 'session',
          version: isFiniteNumber(raw.version) ? raw.version : 0,
          id: raw.id,
          timestamp: raw.timestamp,
          ...(typeof raw.cwd === 'string' ? { cwd: raw.cwd } : {}),
          ...(typeof raw.parentSession === 'string' ? { parentSession: raw.parentSession } : {}),
        }
      } else {
        malformedLines += 1
      }
      continue
    }
    if (typeof raw.id !== 'string' || !(raw.parentId === null || typeof raw.parentId === 'string')) {
      malformedLines += 1
      continue
    }
    entries.push({ ...raw, type: raw.type, id: raw.id, parentId: raw.parentId } as PiSessionEntry)
  }
  return { header, entries, malformedLines }
}

export const piSessionBranchEntries = (entries: readonly PiSessionEntry[], leafId?: string | null): PiSessionEntry[] => {
  const byId = new Map<string, PiSessionEntry>()
  for (const entry of entries) byId.set(entry.id, entry)
  let current: PiSessionEntry | undefined
  if (leafId === undefined || leafId === null) current = entries[entries.length - 1]
  else current = byId.get(leafId)
  if (!current) return []
  const path: PiSessionEntry[] = []
  const seen = new Set<string>()
  while (current) {
    if (seen.has(current.id)) break
    seen.add(current.id)
    path.push(current)
    current = current.parentId === null ? undefined : byId.get(current.parentId)
  }
  path.reverse()
  return path
}

const customRowData = (entry: PiSessionEntry): AsterRowData | undefined => {
  if (entry.type !== 'custom' || entry.customType !== ASTER_ROW_CUSTOM_TYPE) return undefined
  return asterRowDataFromJson(entry.data)
}

const messageRole = (message: unknown): string | undefined => {
  if (!isRecord(message) || typeof message.role !== 'string') return undefined
  return message.role === 'toolResult' ? 'tool' : message.role
}

const metadataByMessageEntry = (path: readonly PiSessionEntry[]): Map<string, { entry: PiSessionEntry; data: AsterRowData }> => {
  const byId = new Map(path.map((entry) => [entry.id, entry]))
  const metadata = new Map<string, { entry: PiSessionEntry; data: AsterRowData }>()
  for (const entry of path) {
    const data = customRowData(entry)
    if (!data || entry.parentId === null || data.kind !== undefined) continue
    const parent = byId.get(entry.parentId)
    if (parent?.type !== 'message') continue
    const parentRole = messageRole(parent.message)
    if (data.role !== undefined && parentRole !== undefined && data.role !== parentRole) continue
    metadata.set(entry.parentId, { entry, data })
  }
  return metadata
}

const toolCallsFromContent = (content: unknown): { id: string; name: string; arguments: unknown }[] => {
  if (!Array.isArray(content)) return []
  const calls: { id: string; name: string; arguments: unknown }[] = []
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'toolCall') continue
    if (typeof block.id !== 'string' || typeof block.name !== 'string') continue
    calls.push({ id: block.id, name: block.name, arguments: block.arguments })
  }
  return calls
}

const rowText = (meta: AsterRowData | undefined, content: string): string => {
  if (meta?.displayText !== undefined) return meta.displayText
  if (meta?.text !== undefined) return meta.text
  return content
}

const statusForAssistant = (stopReason: unknown, meta: AsterRowData | undefined): AgentMessageStatus => {
  if (meta?.status !== undefined) return meta.status === 'running' ? 'stopped' : meta.status
  if (stopReason === 'aborted') return 'stopped'
  if (stopReason === 'error') return 'error'
  return 'done'
}

const assistantErrorMessage = (message: JsonRecord): string | undefined =>
  typeof message.errorMessage === 'string' && message.errorMessage.length > 0 ? message.errorMessage : undefined

const projectUserMessage = (
  entry: PiSessionEntry,
  message: JsonRecord,
  meta: AsterRowData | undefined,
): AgentMessage | null => {
  const content = message.content
  const images = imagesFromContent(content)
  const startedAt = meta?.startedAt ?? timestampMs(message.timestamp) ?? timestampMs(entry.timestamp) ?? 0
  const row: AgentMessage = {
    id: meta?.rowId ?? entry.id,
    role: 'user',
    text: rowText(meta, textFromContent(content)),
    startedAt,
    ...(meta?.endedAt !== undefined ? { endedAt: meta.endedAt } : {}),
    ...(meta?.status !== undefined ? { status: meta.status === 'running' ? 'stopped' : meta.status } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(meta?.references ? { references: meta.references } : {}),
    ...(meta?.skill !== undefined ? { skill: meta.skill } : {}),
    ...(meta?.site !== undefined ? { site: meta.site } : {}),
  }
  return row
}

const projectAssistantMessage = (
  entry: PiSessionEntry,
  message: JsonRecord,
  meta: AsterRowData | undefined,
  toolCalls: Map<string, { name: string; arguments: unknown }>,
): AgentMessage | null => {
  const content = message.content
  for (const call of toolCallsFromContent(content)) {
    toolCalls.set(call.id, { name: call.name, arguments: call.arguments })
  }
  const contentText = textFromContent(content)
  const errorMessage = assistantErrorMessage(message)
  const status = statusForAssistant(message.stopReason, meta)
  const text = contentText || meta?.text || errorMessage || ''
  if (text.length === 0 && status !== 'error') return null
  const startedAt = meta?.startedAt ?? timestampMs(message.timestamp) ?? timestampMs(entry.timestamp) ?? 0
  const duration = isFiniteNumber(message.durationMs) ? message.durationMs : undefined
  const endedAt = meta?.endedAt ?? (duration !== undefined ? startedAt + duration : undefined)
  return {
    id: meta?.rowId ?? entry.id,
    role: 'assistant',
    text,
    status,
    startedAt,
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(meta?.kind !== undefined ? { kind: meta.kind } : {}),
    ...(meta?.result !== undefined ? { result: meta.result } : {}),
    ...(meta?.engineId !== undefined ? { engineId: meta.engineId } : {}),
    ...(meta?.engineName !== undefined ? { engineName: meta.engineName } : {}),
    ...(meta?.model !== undefined ? { model: meta.model } : {}),
    ...(meta?.omitted !== undefined ? { omitted: meta.omitted } : {}),
    ...(meta?.stopReason !== undefined ? { stopReason: meta.stopReason } : {}),
  }
}

const projectToolResultMessage = (
  entry: PiSessionEntry,
  message: JsonRecord,
  meta: AsterRowData | undefined,
  toolCalls: Map<string, { name: string; arguments: unknown }>,
): AgentMessage | null => {
  const toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId : ''
  const call = toolCalls.get(toolCallId)
  const contentText = textFromContent(message.content)
  const isError = message.isError === true
  let status: AgentMessageStatus = isError ? 'error' : 'done'
  if (meta?.status !== undefined) status = meta.status === 'running' ? 'stopped' : meta.status
  const result = message.details !== undefined && message.details !== null ? message.details : meta?.result
  const startedAt = meta?.startedAt ?? timestampMs(message.timestamp) ?? timestampMs(entry.timestamp) ?? 0
  const endedAt = meta?.endedAt ?? timestampMs(message.timestamp) ?? timestampMs(entry.timestamp) ?? 0
  return {
    id: meta?.rowId ?? entry.id,
    role: 'tool',
    text: meta?.text ?? (status === 'error' ? contentText : ''),
    toolName: meta?.toolName ?? (typeof message.toolName === 'string' ? message.toolName : call?.name ?? 'tool'),
    args: meta?.args !== undefined ? meta.args : call?.arguments,
    ...(result !== undefined ? { result } : {}),
    ...(meta?.details !== undefined ? { details: meta.details } : {}),
    status,
    startedAt,
    endedAt,
    ...(meta?.references ? { references: meta.references } : {}),
    ...(meta?.skill !== undefined ? { skill: meta.skill } : {}),
    ...(meta?.site !== undefined ? { site: meta.site } : {}),
  }
}

const projectStandaloneRow = (entry: PiSessionEntry, data: AsterRowData): AgentMessage | null => {
  const role = data.role ?? 'assistant'
  const startedAt = data.startedAt ?? timestampMs(entry.timestamp) ?? 0
  const status = data.status === 'running' ? 'stopped' : data.status
  if (role === 'user') {
    return {
      id: data.rowId,
      role,
      text: data.displayText ?? data.text ?? '',
      startedAt,
      ...(data.endedAt !== undefined ? { endedAt: data.endedAt } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(data.references ? { references: data.references } : {}),
      ...(data.skill !== undefined ? { skill: data.skill } : {}),
      ...(data.site !== undefined ? { site: data.site } : {}),
    }
  }
  if (role === 'tool') {
    return {
      id: data.rowId,
      role,
      text: data.text ?? '',
      toolName: data.toolName ?? 'tool',
      ...(data.args !== undefined ? { args: data.args } : {}),
      ...(data.result !== undefined ? { result: data.result } : {}),
      ...(data.details !== undefined ? { details: data.details } : {}),
      status: status ?? 'done',
      startedAt,
      endedAt: data.endedAt ?? startedAt,
      ...(data.references ? { references: data.references } : {}),
      ...(data.skill !== undefined ? { skill: data.skill } : {}),
      ...(data.site !== undefined ? { site: data.site } : {}),
    }
  }
  const text = data.text ?? data.displayText ?? ''
  const finalStatus = status ?? 'done'
  if (text.length === 0 && finalStatus !== 'error' && data.kind === undefined) return null
  return {
    id: data.rowId,
    role: 'assistant',
    text,
    status: finalStatus,
    startedAt,
    ...(data.endedAt !== undefined ? { endedAt: data.endedAt } : {}),
    ...(data.kind !== undefined ? { kind: data.kind } : {}),
    ...(data.result !== undefined ? { result: data.result } : {}),
    ...(data.engineId !== undefined ? { engineId: data.engineId } : {}),
    ...(data.engineName !== undefined ? { engineName: data.engineName } : {}),
    ...(data.model !== undefined ? { model: data.model } : {}),
    ...(data.omitted !== undefined ? { omitted: data.omitted } : {}),
    ...(data.stopReason !== undefined ? { stopReason: data.stopReason } : {}),
  }
}

export interface PiChatProjection {
  header: PiSessionHeader | null
  entries: PiSessionEntry[]
  messages: AgentMessage[]
  rowEntryIds: Map<string, string>
  name: string
  engineId?: string
  model?: string
  effort?: string
  createdAt: number
  updatedAt: number
  summary: ChatSummary
}

export interface ProjectPiChatOptions {
  header?: PiSessionHeader | null
  leafId?: string | null
  chatId?: string
  updatedAt?: number
  readOnly?: boolean
}

const latestMeta = (path: readonly PiSessionEntry[]): { name?: string; engineId?: string; model?: string; effort?: string } => {
  let name: string | undefined
  let engineId: string | undefined
  let model: string | undefined
  let effort: string | undefined
  for (const entry of path) {
    if (entry.type === 'session_info' && typeof entry.name === 'string' && entry.name.trim().length > 0) {
      name = entry.name.trim()
    } else if (entry.type === 'model_change') {
      if (typeof entry.provider === 'string') engineId = entry.provider
      if (typeof entry.modelId === 'string') model = entry.modelId
    } else if (entry.type === 'thinking_level_change' && typeof entry.thinkingLevel === 'string') {
      effort = entry.thinkingLevel
    }
  }
  return {
    ...(name !== undefined ? { name } : {}),
    ...(engineId !== undefined ? { engineId } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
  }
}

export const previewOfMessages = (messages: readonly AgentMessage[]): string | undefined => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.kind !== undefined) continue
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const text = message.text.trim()
    if (text.length === 0) continue
    return text.slice(0, 220)
  }
  return undefined
}

export interface ChatSummaryInput {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  messages: readonly AgentMessage[]
  readOnly?: boolean
}

export const summarizeChatMessages = (input: ChatSummaryInput): ChatSummary => {
  const preview = previewOfMessages(input.messages)
  return {
    id: input.id,
    name: input.name.trim().length > 0 ? input.name.trim() : 'New chat',
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    messageCount: input.messages.length,
    ...(preview !== undefined ? { preview } : {}),
    ...(input.readOnly ? { readOnly: true } : {}),
  }
}

export const projectPiChatEntries = (rawEntries: readonly unknown[], options: ProjectPiChatOptions = {}): PiChatProjection => {
  const entries: PiSessionEntry[] = []
  for (const raw of rawEntries) {
    if (!isRecord(raw) || typeof raw.type !== 'string' || typeof raw.id !== 'string') continue
    if (!(raw.parentId === null || typeof raw.parentId === 'string')) continue
    entries.push({ ...raw, type: raw.type, id: raw.id, parentId: raw.parentId } as PiSessionEntry)
  }
  const path = piSessionBranchEntries(entries, options.leafId)
  const omittedEntryIds = new Set<string>()
  for (const entry of path) {
    const raw = entry as unknown as Record<string, unknown>
    if (raw.type === 'context_edit' && raw.replacement === null && typeof raw.targetId === 'string') {
      omittedEntryIds.add(raw.targetId)
    }
  }
  const metadata = metadataByMessageEntry(path)
  const attachedEntryIds = new Set([...metadata.values()].map((item) => item.entry.id))
  const messages: AgentMessage[] = []
  const rowEntryIds = new Map<string, string>()
  const rowIndexById = new Map<string, number>()
  const upsertRow = (row: AgentMessage, entryId: string): void => {
    const existing = rowIndexById.get(row.id)
    if (existing === undefined) {
      rowIndexById.set(row.id, messages.length)
      messages.push(row)
    } else {
      // A later aster.row for the same rowId updates the row in place, so card order stays stable.
      messages[existing] = row
    }
    rowEntryIds.set(row.id, entryId)
  }
  const toolCalls = new Map<string, { name: string; arguments: unknown }>()

  for (const entry of path) {
    if (omittedEntryIds.has(entry.id)) continue
    if (entry.type === 'message') {
      const message = entry.message
      if (!isRecord(message)) continue
      const attached = metadata.get(entry.id)
      const meta = attached?.data
      const rowEntryId = attached?.entry.id ?? entry.id
      let row: AgentMessage | null = null
      if (message.role === 'user') row = projectUserMessage(entry, message, meta)
      else if (message.role === 'assistant') row = projectAssistantMessage(entry, message, meta, toolCalls)
      else if (message.role === 'toolResult') row = projectToolResultMessage(entry, message, meta, toolCalls)
      if (!row) continue
      upsertRow(row, rowEntryId)
      continue
    }
    if (entry.type === 'custom' && entry.customType === ASTER_ROW_CUSTOM_TYPE) {
      const data = customRowData(entry)
      if (!data) continue
      if (attachedEntryIds.has(entry.id)) continue
      const row = projectStandaloneRow(entry, data)
      if (!row) continue
      upsertRow(row, entry.id)
    }
  }

  const meta = latestMeta(path)
  const header = options.header ?? null
  const headerCreatedAt = timestampMs(header?.timestamp)
  const firstEntryAt = path.length > 0 ? timestampMs(path[0]!.timestamp) : undefined
  let lastEntryAt: number | undefined
  for (const entry of path) {
    const at = timestampMs(entry.timestamp)
    if (at !== undefined && (lastEntryAt === undefined || at > lastEntryAt)) lastEntryAt = at
  }
  const createdAt = headerCreatedAt ?? firstEntryAt ?? lastEntryAt ?? options.updatedAt ?? 0
  const updatedAt = options.updatedAt ?? lastEntryAt ?? createdAt
  const id = options.chatId ?? header?.id ?? ''
  const name = meta.name ?? 'New chat'
  const summary = summarizeChatMessages({ id, name, createdAt, updatedAt, messages, ...(options.readOnly ? { readOnly: true } : {}) })

  return {
    header,
    entries,
    messages,
    rowEntryIds,
    name,
    ...(meta.engineId !== undefined ? { engineId: meta.engineId } : {}),
    ...(meta.model !== undefined ? { model: meta.model } : {}),
    ...(meta.effort !== undefined ? { effort: meta.effort } : {}),
    createdAt,
    updatedAt,
    summary,
  }
}

export const projectPiChatJsonl = (text: string, options: Omit<ProjectPiChatOptions, 'header'> = {}): PiChatProjection => {
  const parsed = parsePiSessionJsonl(text)
  return projectPiChatEntries(parsed.entries, { ...options, header: parsed.header })
}
