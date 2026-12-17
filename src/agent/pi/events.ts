/**
 * pi `AgentSessionEvent` -> Aster transcript rows and run status.
 *
 * This is the only place pi's event shapes are interpreted. The renderer never sees pi's raw
 * events or `AssistantMessage`; it keeps receiving the existing `AgentState` snapshot whose
 * `transcript` holds `AgentMessage[]` rows. The mapping follows the table in the #227 design:
 *
 *   - assistant rows are created lazily on the first text delta (a tool-only round adds no empty row);
 *   - user rows keep the display text registered by `beginPrompt` rather than the wire text;
 *   - tool rows are keyed by `toolCallId` and finalized once on `tool_execution_end`;
 *   - only a normally completed run lets the queue continue (`canContinueQueue`).
 */
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type { AgentImage, AgentMessage, AgentReference, AgentRunStatus } from '../../shared/types'

export type PiRunOutcome = 'completed' | 'aborted' | 'error'

export interface PromptRowInput {
  text: string
  images?: AgentImage[]
  references?: AgentReference[]
  skill?: string
  site?: string
}

export interface AsterPiEventMapperOptions {
  newId?: () => string
  now?: () => number
  engineId?: string
  engineName?: string
  model?: string
}

type UnknownRecord = Record<string, unknown>

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const recordOf = (value: unknown): UnknownRecord => (isRecord(value) ? value : {})

const contentBlocks = (content: unknown): UnknownRecord[] =>
  Array.isArray(content) ? content.filter(isRecord) : []

const textFromContent = (content: unknown): string => {
  if (typeof content === 'string') return content
  return contentBlocks(content)
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('')
}

const imagesFromContent = (content: unknown): AgentImage[] =>
  contentBlocks(content).flatMap((block) =>
    block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string'
      ? [{ mediaType: block.mimeType, data: block.data }]
      : []
  )

const statusForStopReason = (stopReason: unknown): 'done' | 'stopped' | 'error' => {
  if (stopReason === 'aborted') return 'stopped'
  if (stopReason === 'error') return 'error'
  return 'done'
}

export class AsterPiEventMapper {
  readonly rows: AgentMessage[] = []
  readonly entryIdsByRowId = new Map<string, string>()
  status: AgentRunStatus = 'idle'
  runtimeError: string | undefined
  outcome: PiRunOutcome | null = null
  settled = false
  canContinueQueue = false
  chatName: string | undefined
  thinkingLevel: string | undefined
  lastCompactionError: string | undefined
  lastAssistantUsage: unknown
  private readonly newId: () => string
  private readonly now: () => number
  private readonly engineId: string | undefined
  private readonly engineName: string | undefined
  private readonly model: string | undefined
  private pendingUserId: string | null = null
  private assistantRowId: string | null = null
  private readonly toolRowIds = new Map<string, string>()

  constructor(options: AsterPiEventMapperOptions = {}) {
    this.newId = options.newId ?? (() => crypto.randomUUID())
    this.now = options.now ?? (() => Date.now())
    this.engineId = options.engineId
    this.engineName = options.engineName
    this.model = options.model
  }

  /** Called by the host before `session.prompt()` so the user's display row exists immediately. */
  beginPrompt(input: PromptRowInput): string {
    const id = this.newId()
    const row: AgentMessage = {
      id,
      role: 'user',
      text: input.text,
      startedAt: this.now(),
      ...(input.images !== undefined && input.images.length > 0 ? { images: input.images } : {}),
      ...(input.references !== undefined && input.references.length > 0 ? { references: input.references } : {}),
      ...(input.skill !== undefined ? { skill: input.skill } : {}),
      ...(input.site !== undefined ? { site: input.site } : {})
    }
    this.rows.push(row)
    this.pendingUserId = id
    return id
  }

  rowById(id: string): AgentMessage | undefined {
    return this.rows.find((row) => row.id === id)
  }

  rowByToolCallId(toolCallId: string): AgentMessage | undefined {
    const id = this.toolRowIds.get(toolCallId)
    return id === undefined ? undefined : this.rowById(id)
  }

  apply(event: AgentSessionEvent): void {
    switch (event.type) {
      case 'agent_start':
        this.status = 'running'
        this.runtimeError = undefined
        this.outcome = null
        this.settled = false
        this.canContinueQueue = false
        this.assistantRowId = null
        break
      case 'message_start':
        this.onMessageStart(recordOf(event.message))
        break
      case 'message_update':
        this.onMessageUpdate(recordOf(event.message), recordOf(event.assistantMessageEvent))
        break
      case 'message_end':
        this.onMessageEnd(recordOf(event.message))
        break
      case 'tool_execution_start':
        this.onToolExecutionStart(
          typeof event.toolCallId === 'string' ? event.toolCallId : '',
          typeof event.toolName === 'string' ? event.toolName : 'tool',
          event.args
        )
        break
      case 'tool_execution_update':
        this.onToolExecutionUpdate(
          typeof event.toolCallId === 'string' ? event.toolCallId : '',
          event.partialResult
        )
        break
      case 'tool_execution_end':
        this.onToolExecutionEnd(
          typeof event.toolCallId === 'string' ? event.toolCallId : '',
          event.result,
          event.isError === true
        )
        break
      case 'agent_end':
        this.onAgentEnd()
        break
      case 'agent_settled':
        this.settled = true
        if (event.aborted === true && this.outcome === null) this.outcome = 'aborted'
        if (this.outcome === null) this.outcome = 'completed'
        this.status = this.outcome === 'error' ? 'error' : 'idle'
        this.canContinueQueue = this.outcome === 'completed'
        break
      case 'compaction_end':
        if (typeof event.errorMessage === 'string') this.lastCompactionError = event.errorMessage
        break
      case 'session_info_changed':
        this.chatName = event.name
        break
      case 'thinking_level_changed':
        this.thinkingLevel = event.level
        break
      case 'entry_appended': {
        const entry = recordOf(event.entry)
        const data = recordOf(entry.data)
        if (entry.type === 'custom' && entry.customType === 'aster.row' && typeof data.rowId === 'string') {
          if (typeof entry.id === 'string') this.entryIdsByRowId.set(data.rowId, entry.id)
        }
        break
      }
      default:
        break
    }
  }

  private onMessageStart(message: UnknownRecord): void {
    if (message.role === 'user') {
      const text = textFromContent(message.content)
      const existing = this.pendingUserId === null ? undefined : this.rowById(this.pendingUserId)
      if (existing === undefined) {
        const images = imagesFromContent(message.content)
        this.rows.push({
          id: this.newId(),
          role: 'user',
          text,
          startedAt: this.now(),
          ...(images.length > 0 ? { images } : {})
        })
        this.pendingUserId = this.rows[this.rows.length - 1]?.id ?? null
      }
      return
    }
    if (message.role === 'assistant') {
      // A tool-only round should not leave an empty assistant row; wait for the first delta.
      this.assistantRowId = null
    }
  }

  private ensureAssistantRow(): AgentMessage {
    if (this.assistantRowId !== null) {
      const existing = this.rowById(this.assistantRowId)
      if (existing !== undefined) return existing
    }
    const row: AgentMessage = {
      id: this.newId(),
      role: 'assistant',
      text: '',
      status: 'running',
      startedAt: this.now(),
      ...(this.engineId !== undefined ? { engineId: this.engineId } : {}),
      ...(this.engineName !== undefined ? { engineName: this.engineName } : {}),
      ...(this.model !== undefined ? { model: this.model } : {})
    }
    this.rows.push(row)
    this.assistantRowId = row.id
    return row
  }

  private onMessageUpdate(message: UnknownRecord, assistantEvent: UnknownRecord): void {
    if (message.role !== 'assistant') return
    if (assistantEvent.type !== 'text_delta' || typeof assistantEvent.delta !== 'string') return
    const delta = assistantEvent.delta
    if (delta === '') return
    const row = this.ensureAssistantRow()
    row.text += delta
  }

  private onMessageEnd(message: UnknownRecord): void {
    const role = message.role
    if (role === 'user') {
      this.onMessageStart(message)
      return
    }
    if (role === 'assistant') {
      this.finalizeAssistant(message)
      return
    }
    if (role === 'toolResult') {
      const toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId : ''
      const row = this.rowByToolCallId(toolCallId)
      if (row !== undefined && row.status === 'running') {
        this.finalizeToolRow(row, message.details, message.isError === true, textFromContent(message.content))
      }
    }
  }

  private finalizeAssistant(message: UnknownRecord): void {
    const finalText = textFromContent(message.content)
    const stopReason = message.stopReason
    const status = statusForStopReason(stopReason)
    const errorMessage = typeof message.errorMessage === 'string' ? message.errorMessage : undefined
    if (isRecord(message.usage)) this.lastAssistantUsage = message.usage

    if (status === 'error') {
      this.outcome = 'error'
      this.runtimeError = errorMessage ?? 'The model returned an error.'
    } else if (status === 'stopped') {
      this.outcome = 'aborted'
    }

    const existing = this.assistantRowId === null ? undefined : this.rowById(this.assistantRowId)
    if (existing === undefined && finalText === '' && errorMessage === undefined) return
    const row = existing ?? this.ensureAssistantRow()
    if (finalText !== '') row.text = finalText
    row.status = status
    row.endedAt = this.now()
    this.assistantRowId = null
  }

  private onToolExecutionStart(toolCallId: string, toolName: string, args: unknown): void {
    const existing = this.rowByToolCallId(toolCallId)
    if (existing !== undefined) {
      existing.toolName = toolName
      existing.args = args
      existing.status = 'running'
      return
    }
    const row: AgentMessage = {
      id: this.newId(),
      role: 'tool',
      text: '',
      toolName,
      args,
      status: 'running',
      startedAt: this.now()
    }
    this.rows.push(row)
    if (toolCallId !== '') this.toolRowIds.set(toolCallId, row.id)
  }

  private onToolExecutionUpdate(toolCallId: string, partialResult: unknown): void {
    const row = this.rowByToolCallId(toolCallId)
    if (row === undefined) return
    const partial = recordOf(partialResult)
    row.details = partial.details !== undefined ? partial.details : partialResult
  }

  private onToolExecutionEnd(toolCallId: string, result: unknown, isError: boolean): void {
    const row = this.rowByToolCallId(toolCallId)
    if (row === undefined) return
    const resultRecord = recordOf(result)
    const details = resultRecord.details
    const errorText = isError
      ? (typeof recordOf(details).error === 'string'
          ? (recordOf(details).error as string)
          : textFromContent(resultRecord.content)) || 'Tool failed'
      : ''
    this.finalizeToolRow(row, details !== undefined ? details : result, isError, errorText)
  }

  private finalizeToolRow(row: AgentMessage, details: unknown, isError: boolean, errorText: string): void {
    row.status = isError ? 'error' : 'done'
    row.endedAt = this.now()
    row.result = details
    if (isError) row.text = errorText
  }

  private onAgentEnd(): void {
    if (this.outcome === null) this.outcome = 'completed'
    this.status = this.outcome === 'error' ? 'error' : 'idle'
    this.canContinueQueue = this.outcome === 'completed'
  }
}
