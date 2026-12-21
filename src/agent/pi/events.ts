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
import type { AgentSessionEvent, SessionManager } from '@earendil-works/pi-coding-agent'
import type { AgentImage, AgentMessage, AgentReference, AgentRetryState, AgentRunStatus } from '../../shared/types'

export type PiRunOutcome = 'completed' | 'aborted' | 'error'

export interface PromptRowInput {
  text: string
  images?: AgentImage[]
  references?: AgentReference[]
  skill?: string
  site?: string
}

export interface AsterPiEventMapperOptions {
  /** Existing rows to adopt (opening a persisted chat); the array identity is kept. */
  rows?: AgentMessage[]
  newId?: () => string
  now?: () => number
  engineId?: string
  engineName?: string
  model?: string
  /** When supplied, every finalized row is persisted as an `aster.row` custom entry. */
  sessionManager?: SessionManager
  /** Called when pi delivers a queued steer as a user message. */
  onSteerDelivered?: (wireText: string) => void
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

export const SCREENSHOT_PLACEHOLDER = '[screenshot omitted after reload]'

/** Replace embedded screenshot bytes before they reach the append-only session file. */
const sanitizeScreenshotFields = (value: unknown, seen = new Set<unknown>()): void => {
  if (typeof value !== 'object' || value === null || seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) sanitizeScreenshotFields(item, seen)
    return
  }
  const record = value as Record<string, unknown>
  if (typeof record.dataUrl === 'string' && record.dataUrl !== '') record.dataUrl = SCREENSHOT_PLACEHOLDER
  for (const [key, child] of Object.entries(record)) {
    if (key === 'dataUrl') continue
    sanitizeScreenshotFields(child, seen)
  }
}

export class AsterPiEventMapper {
  readonly rows: AgentMessage[]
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
  retry: AgentRetryState | undefined
  private readonly newId: () => string
  private readonly now: () => number
  private engineId: string | undefined
  private engineName: string | undefined
  private model: string | undefined
  private readonly sessionManager: SessionManager | undefined
  private readonly onSteerDelivered: ((wireText: string) => void) | undefined
  private readonly persistedRowIds = new Set<string>()
  private readonly scheduledRowIds = new Set<string>()
  private readonly standaloneRowIds = new Set<string>()
  private readonly pendingPersistToolIds = new Set<string>()
  private readonly pendingDeliveries: Array<{ wireText: string; input: PromptRowInput }> = []
  private pendingUserId: string | null = null
  private currentUserId: string | null = null
  private assistantRowId: string | null = null
  private readonly toolRowIds = new Map<string, string>()

  constructor(options: AsterPiEventMapperOptions = {}) {
    this.rows = options.rows ?? []
    this.newId = options.newId ?? (() => crypto.randomUUID())
    this.now = options.now ?? (() => Date.now())
    this.engineId = options.engineId
    this.engineName = options.engineName
    this.model = options.model
    this.sessionManager = options.sessionManager
    this.onSteerDelivered = options.onSteerDelivered
  }

  /** Called by the host before `session.prompt()` so the user's display row exists immediately. */
  beginPrompt(input: PromptRowInput): string {
    this.retry = undefined
    const id = this.newId()
    this.rows.push(this.userRow(id, input))
    this.pendingUserId = id
    return id
  }

  private userRow(id: string, input: PromptRowInput): AgentMessage {
    return {
      id,
      role: 'user',
      text: input.text,
      startedAt: this.now(),
      ...(input.images !== undefined && input.images.length > 0 ? { images: input.images } : {}),
      ...(input.references !== undefined && input.references.length > 0 ? { references: input.references } : {}),
      ...(input.skill !== undefined ? { skill: input.skill } : {}),
      ...(input.site !== undefined ? { site: input.site } : {})
    }
  }

  /** A steer has been put into pi's queue; its display row appears when pi delivers the user message. */
  expectDelivery(wireText: string, input: PromptRowInput): void {
    this.pendingDeliveries.push({ wireText, input })
  }

  /** A steer was taken back before pi delivered it. */
  forgetDelivery(wireText: string): void {
    const index = this.pendingDeliveries.findIndex((entry) => entry.wireText === wireText)
    if (index >= 0) this.pendingDeliveries.splice(index, 1)
  }

  /** Steers still in this list did not reach pi and will start later as ordinary queued prompts. */
  clearPendingDeliveries(): void {
    this.pendingDeliveries.length = 0
  }

  rowById(id: string): AgentMessage | undefined {
    return this.rows.find((row) => row.id === id)
  }

  /** Update the engine/model stamped on assistant rows created after an in-chat switch. */
  setEngine(engineId: string, engineName: string | undefined, model: string): void {
    this.engineId = engineId
    this.engineName = engineName
    this.model = model
  }

  /** Adopt a row appended by a non-run writer (skill cards) and persist it as a standalone row. */
  adoptRow(row: AgentMessage): void {
    if (this.rowById(row.id) !== undefined) return
    this.rows.push(row)
    this.standaloneRowIds.add(row.id)
    this.persistRow(row)
  }

  /** The assistant row currently receiving text deltas, for the incremental streaming event. */
  streamingRow(): AgentMessage | undefined {
    return this.assistantRowId === null ? undefined : this.rowById(this.assistantRowId)
  }

  rowByToolCallId(toolCallId: string): AgentMessage | undefined {
    const id = this.toolRowIds.get(toolCallId)
    return id === undefined ? undefined : this.rowById(id)
  }

  /** Add a UI-only row (engine switch, skill card) and persist it as its own custom entry. */
  addUiRow(row: AgentMessage): void {
    this.rows.push(row)
    this.standaloneRowIds.add(row.id)
    this.persistRow(row)
  }

  /** Patch a row in place; a standalone UI row gets a fresh custom entry carrying the latest metadata. */
  patchRow(id: string, patch: Partial<AgentMessage>): void {
    const row = this.rowById(id)
    if (row === undefined) return
    Object.assign(row, patch)
    if (this.persistedRowIds.has(id) && this.standaloneRowIds.has(id)) this.persistRow(row, true)
  }

  /** Attach the recorded reason to rows the stop already marked stopped. */
  markStopReason(reason: string): void {
    for (const row of this.rows) {
      if (row.status === 'stopped') row.stopReason = reason as NonNullable<AgentMessage['stopReason']>
    }
  }

  /** A stop patches anything still running to stopped; the persisted metadata is updated too. */
  markStopped(): void {
    this.retry = undefined
    const endedAt = this.now()
    for (const row of this.rows) {
      if (row.status !== 'running') continue
      row.status = 'stopped'
      row.endedAt = endedAt
      if (this.persistedRowIds.has(row.id)) this.persistRow(row, true)
    }
    if (this.outcome === null) this.outcome = 'aborted'
    this.status = 'idle'
    this.canContinueQueue = false
  }

  private persistRow(row: AgentMessage, force = false): void {
    if (this.sessionManager === undefined) return
    if (!force && this.persistedRowIds.has(row.id)) return
    const meta = this.rowMeta(row, !this.standaloneRowIds.has(row.id))
    this.persistedRowIds.add(row.id)
    this.scheduledRowIds.delete(row.id)
    const entryId = this.sessionManager.appendCustomEntry('aster.row', meta)
    this.entryIdsByRowId.set(row.id, entryId)
  }

  /**
   * Message entries are persisted by AgentSession after our listener returns, so the metadata entry
   * is appended on the next microtask: that keeps it a child of the message entry and makes a branch
   * at this row include the message itself.
   */
  private persistRowAfterMessage(row: AgentMessage): void {
    if (this.sessionManager === undefined) return
    if (this.persistedRowIds.has(row.id) || this.scheduledRowIds.has(row.id)) return
    this.scheduledRowIds.add(row.id)
    queueMicrotask(() => {
      if (!this.scheduledRowIds.delete(row.id) || this.persistedRowIds.has(row.id)) return
      this.persistRow(row)
    })
  }

  /** Flat metadata shape shared with `src/shared/pi-chat-projection.ts` (`AsterRowData`). */
  private rowMeta(row: AgentMessage, attached: boolean): Record<string, unknown> {
    const data: Record<string, unknown> = { rowId: row.id, role: row.role }
    if (row.kind !== undefined) data.kind = row.kind
    if (!attached) {
      if (row.role === 'user') data.displayText = row.text
      else data.text = row.text
      if (row.result !== undefined) data.result = row.result
      if (row.toolName !== undefined) data.toolName = row.toolName
      if (row.args !== undefined) data.args = row.args
      if (row.details !== undefined) data.details = row.details
    } else if (row.role === 'user') {
      data.displayText = row.text
      if (row.images !== undefined && row.images.length > 0) data.imageCount = row.images.length
    } else if (row.role === 'tool') {
      if (row.toolName !== undefined) data.toolName = row.toolName
      if (row.args !== undefined) data.args = row.args
      if (row.text.length > 0) data.text = row.text
      if (row.details !== undefined) data.details = row.details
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
    sanitizeScreenshotFields(data)
    return data
  }

  /**
   * The live agent state keeps the full tool result (including screenshot bytes for the model), while
   * the persisted toolResult message gets a sanitized copy. AgentSession appends `event.message` after
   * notifying listeners, so replacing the event's message here writes only the on-disk copy.
   */
  private sanitizePersistedMessage(event: AgentSessionEvent, message: UnknownRecord): void {
    if (message.role !== 'toolResult') return
    const copy = structuredClone(message) as UnknownRecord
    sanitizeScreenshotFields(copy.details)
    if (Array.isArray(copy.content)) {
      copy.content = copy.content.map((block) => {
        if (!isRecord(block) || block.type !== 'image') return block
        return { type: 'text', text: '[image omitted after reload]' }
      })
    }
    ;(event as unknown as { message: unknown }).message = copy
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
      case 'message_end': {
        const message = recordOf(event.message)
        this.onMessageEnd(message)
        this.sanitizePersistedMessage(event, message)
        break
      }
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
        this.retry = undefined
        if (event.aborted === true && this.outcome === null) this.outcome = 'aborted'
        if (this.outcome === null) this.outcome = 'completed'
        this.status = this.outcome === 'error' ? 'error' : 'idle'
        this.canContinueQueue = this.outcome === 'completed'
        break
      case 'auto_retry_start':
        this.removeTrailingRetryFailure()
        this.retry = {
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
          delayMs: event.delayMs,
          error: event.errorMessage
        }
        this.status = 'running'
        this.runtimeError = undefined
        this.outcome = null
        this.canContinueQueue = false
        break
      case 'auto_retry_end':
        this.retry = undefined
        if (!event.success && event.finalError !== undefined && this.outcome === null) {
          this.runtimeError = event.finalError
        }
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
      if (existing !== undefined) {
        this.currentUserId = existing.id
        this.pendingUserId = null
        return
      }
      const deliveryIndex = this.pendingDeliveries.findIndex((entry) => entry.wireText === text)
      if (deliveryIndex >= 0) {
        const delivery = this.pendingDeliveries.splice(deliveryIndex, 1)[0]!
        const row = this.userRow(this.newId(), delivery.input)
        this.rows.push(row)
        this.currentUserId = row.id
        this.onSteerDelivered?.(delivery.wireText)
        return
      }
      const images = imagesFromContent(message.content)
      const row: AgentMessage = {
        id: this.newId(),
        role: 'user',
        text,
        startedAt: this.now(),
        ...(images.length > 0 ? { images } : {})
      }
      this.rows.push(row)
      this.currentUserId = row.id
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
      if (this.currentUserId === null) this.onMessageStart(message)
      const row = this.currentUserId === null ? undefined : this.rowById(this.currentUserId)
      if (row !== undefined) this.persistRowAfterMessage(row)
      return
    }
    if (role === 'assistant') {
      this.finalizeAssistant(message)
      return
    }
    if (role === 'toolResult') {
      const toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId : ''
      const row = this.rowByToolCallId(toolCallId)
      if (row === undefined) return
      if (row.status === 'running') {
        this.finalizeToolRow(row, message.details, message.isError === true, textFromContent(message.content))
      }
      this.pendingPersistToolIds.delete(toolCallId)
      this.persistRowAfterMessage(row)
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
    this.persistRowAfterMessage(row)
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
    this.pendingPersistToolIds.add(toolCallId)
  }

  private finalizeToolRow(row: AgentMessage, details: unknown, isError: boolean, errorText: string): void {
    row.status = isError ? 'error' : 'done'
    row.endedAt = this.now()
    row.result = details
    if (isError) row.text = errorText
  }

  /** Before pi retries, the failed assistant attempt is not part of the visible reply. */
  private removeTrailingRetryFailure(): void {
    while (this.rows.length > 0) {
      const last = this.rows[this.rows.length - 1]!
      if (last.role !== 'assistant' || last.status !== 'error') break
      this.rows.pop()
      this.scheduledRowIds.delete(last.id)
      if (this.assistantRowId === last.id) this.assistantRowId = null
      this.currentUserId = null
      this.outcome = null
      this.runtimeError = undefined
    }
  }

  private onAgentEnd(): void {
    for (const toolCallId of this.pendingPersistToolIds) {
      const row = this.rowByToolCallId(toolCallId)
      if (row !== undefined) this.persistRowAfterMessage(row)
    }
    this.pendingPersistToolIds.clear()
    if (this.outcome === null) this.outcome = 'completed'
    this.status = this.outcome === 'error' ? 'error' : 'idle'
    this.canContinueQueue = this.outcome === 'completed'
  }
}
