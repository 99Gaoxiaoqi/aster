/**
 * `streamSimple` bridges for the direct and CLI runners.
 *
 * The three runners keep their own turn implementations; this module only adapts them to the
 * provider shape `ModelRuntime.registerProvider` expects. A pi `TranscriptContext` is converted to
 * the `StoredWireMessage[]` + tool table the runners already consume, and their result is emitted as
 * an `AssistantMessageEventStream` so the same AgentSession loop drives all four engines.
 */
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Model,
  SimpleStreamOptions,
  ToolCall,
  TranscriptContext
} from '@earendil-works/pi-ai'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { StoredToolCall, StoredWireMessage } from '../chat-store'
import type { AgentEngine, EngineTurnRequest, EngineTurnResult, ToolFunctionSpec } from '../engines/contract'

export const BRIDGE_CONTEXT_WINDOW = 1_000_000
export const BRIDGE_MAX_TOKENS = 16_384

export const bridgeProviderId = (engineId: string): string => 'aster-' + engineId
export const bridgeApiId = (engineId: string): string => 'aster-' + engineId

type EventStreamFactory = () => AssistantMessageEventStream

let eventStreamFactory: Promise<EventStreamFactory> | null = null

const loadEventStreamFactory = (): Promise<EventStreamFactory> => {
  eventStreamFactory ??= import('@earendil-works/pi-ai').then(
    (module) => module.createAssistantMessageEventStream as EventStreamFactory
  )
  return eventStreamFactory
}

const zeroUsage = (): AssistantMessage['usage'] => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
})

const parseArguments = (input: string): Record<string, unknown> => {
  try {
    const parsed: unknown = input.trim() === '' ? {} : JSON.parse(input)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((block) => {
      if (typeof block !== 'object' || block === null) return []
      const record = block as Record<string, unknown>
      return record.type === 'text' && typeof record.text === 'string' ? [record.text] : []
    })
    .join('')
}

const imagesOf = (content: unknown): Array<{ mediaType: string; data: string }> => {
  if (!Array.isArray(content)) return []
  return content.flatMap((block) => {
    if (typeof block !== 'object' || block === null) return []
    const record = block as Record<string, unknown>
    return record.type === 'image' && typeof record.data === 'string' && typeof record.mimeType === 'string'
      ? [{ mediaType: record.mimeType, data: record.data }]
      : []
  })
}

const toToolSpecs = (tools: readonly { name: string; description?: string; parameters?: unknown }[]): ToolFunctionSpec[] =>
  tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    parameters:
      typeof tool.parameters === 'object' && tool.parameters !== null && !Array.isArray(tool.parameters)
        ? (tool.parameters as ToolFunctionSpec['parameters'])
        : { type: 'object', properties: {}, additionalProperties: false }
  }))

export interface BridgeContext {
  systemPrompt: string
  history: StoredWireMessage[]
  tools: ToolFunctionSpec[]
}

/** Convert the provider-facing pi transcript back to the shape the existing runners consume. */
export const bridgeContext = (context: TranscriptContext): BridgeContext => {
  const system: string[] = []
  const tools = new Map<string, { name: string; description?: string; parameters?: unknown }>()
  const history: StoredWireMessage[] = []

  for (const message of context.messages) {
    if (message.role === 'system') {
      const text = textOf(message.content)
      if (text !== '') system.push(text)
      for (const tool of message.toolsAdded ?? []) tools.set(tool.name, tool)
      for (const removed of message.toolsRemoved ?? []) tools.delete(removed.name)
      continue
    }
    if (message.role === 'user') {
      const images = imagesOf(message.content)
      history.push({
        role: 'user',
        content: textOf(message.content),
        ...(images.length > 0 ? { images } : {})
      })
      continue
    }
    if (message.role === 'assistant') {
      const content = textOf(message.content)
      const toolCalls: StoredToolCall[] = []
      for (const block of message.content) {
        if (block.type !== 'toolCall') continue
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: JSON.stringify(block.arguments ?? {})
        })
      }
      if (content !== '' || toolCalls.length > 0) {
        history.push({
          role: 'assistant',
          content,
          ...(toolCalls.length > 0 ? { toolCalls } : {})
        })
      }
      continue
    }
    if (message.role === 'toolResult') {
      const images = imagesOf(message.content)
      const content = textOf(message.content)
      history.push({
        role: 'tool',
        toolCallId: message.toolCallId,
        content:
          images.length === 0
            ? content
            : content + `\n[${images.length} tool-result image(s) omitted: this runner cannot receive image data.]`
      })
    }
  }

  return { systemPrompt: system.join('\n\n'), history, tools: toToolSpecs([...tools.values()]) }
}

export interface BridgeModelOptions {
  engine: AgentEngine
  engineId: string
  modelId: string
  conversationId: string
  budgetTokens: number
  budgetChars?: number
  supportsImages?: boolean
  apiKey?: string
}

const assistantMessage = (
  model: Model<Api>,
  timestamp: number,
  content: AssistantMessage['content'],
  stopReason: AssistantMessage['stopReason'],
  errorMessage?: string
): AssistantMessage => ({
  role: 'assistant',
  content,
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: zeroUsage(),
  stopReason,
  timestamp,
  ...(errorMessage === undefined ? {} : { errorMessage })
})

const createBridgeStream = (
  createStream: EventStreamFactory,
  options: BridgeModelOptions
): ((model: Model<Api>, context: TranscriptContext, streamOptions?: SimpleStreamOptions) => AssistantMessageEventStream) => {
  return (model, context, streamOptions) => {
    const stream = createStream()
    const timestamp = Date.now()
    const signal = streamOptions?.signal ?? new AbortController().signal
    const converted = bridgeContext(context)
    const request: EngineTurnRequest = {
      history: converted.history,
      systemPrompt: converted.systemPrompt,
      tools: converted.tools,
      model: model.id,
      conversationId: options.conversationId,
      effort: streamOptions?.reasoning ?? null,
      budgetTokens: options.budgetTokens,
      ...(options.budgetChars === undefined ? {} : { budgetChars: options.budgetChars }),
      signal,
      onText: (delta) => {
        if (delta === '') return
        const partial = assistantMessage(model, timestamp, [{ type: 'text', text: delta }], 'pending')
        stream.push({ type: 'text_delta', contentIndex: 0, delta, partial })
      }
    }

    stream.push({ type: 'start', partial: assistantMessage(model, timestamp, [], 'pending') })
    void options.engine.completeTurn(request).then(
      (result: EngineTurnResult) => {
        const content: AssistantMessage['content'] = []
        if (result.content !== '' || result.toolCalls.length === 0) {
          content.push({ type: 'text', text: result.content })
        }
        for (const call of result.toolCalls) {
          content.push({
            type: 'toolCall',
            id: call.id,
            name: call.name,
            arguments: parseArguments(call.arguments) as ToolCall['arguments']
          } satisfies ToolCall)
        }
        const stopReason = result.toolCalls.length > 0 ? 'toolUse' : 'stop'
        const message = assistantMessage(model, result.startedAt || timestamp, content, stopReason)
        stream.push({ type: 'done', reason: stopReason, message })
      },
      (error: unknown) => {
        const aborted = signal.aborted
        const message = assistantMessage(
          model,
          timestamp,
          [],
          aborted ? 'aborted' : 'error',
          error instanceof Error ? error.message : String(error)
        )
        stream.push({ type: 'error', reason: aborted ? 'aborted' : 'error', error: message })
      }
    )
    return stream
  }
}

/** Register one bridge provider/model on the runtime and return the registered model. */
export const registerBridgeModel = async (
  runtime: ModelRuntime,
  options: BridgeModelOptions
): Promise<Model<Api>> => {
  const createStream = await loadEventStreamFactory()
  const providerId = bridgeProviderId(options.engineId)
  const api = bridgeApiId(options.engineId)
  const baseUrl = 'http://aster.invalid'
  const input: Array<'text' | 'image'> = options.supportsImages === true ? ['text', 'image'] : ['text']
  runtime.registerProvider(providerId, {
    name: 'Aster ' + options.engineId,
    baseUrl,
    apiKey: options.apiKey ?? 'aster-bridge',
    api,
    streamSimple: createBridgeStream(createStream, options),
    models: [
      {
        id: options.modelId,
        name: options.modelId,
        api,
        baseUrl,
        input,
        reasoning: true,
        contextWindow: BRIDGE_CONTEXT_WINDOW,
        maxTokens: BRIDGE_MAX_TOKENS,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      }
    ]
  })
  const model = runtime.getModel(providerId, options.modelId)
  if (model === undefined) throw new Error(`the pi runtime did not register bridge model ${options.modelId}`)
  return model
}
