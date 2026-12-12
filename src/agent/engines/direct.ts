/**
 * Aster's own runner: OpenAI Chat Completions and Anthropic Messages, spoken directly.
 *
 * Extracted from the conversation module so that "which runner" is a real choice. The wire formats,
 * streaming parsers and tool-call assembly are unchanged: this is the same implementation the app has
 * always used, now behind the turn interface. It sends no effort parameter - the catalog says so, and
 * the negotiation therefore never hands it one.
 */
import type { ProviderConfig } from '../../shared/types'
import { providerEndpoint } from '../../shared/provider-endpoint'
import { DIRECT_EFFORT_LEVELS, inheritCapabilities, OMITTED_IMAGE_NOTICE, withConfiguredModel } from '../../shared/engines'
import { classifyEngineSay, endpointHostOf, engineSayOf, type EngineFailure } from '../../shared/engine-failure'
import { discoverProviderModels } from '../model-discovery'
import { fitToBudget, type WireMessageLike } from '../context-budget'
import type { StoredWireMessage } from '../chat-store'
import type { AgentEngine, EngineTurnRequest, EngineTurnResult, PendingToolCall } from './contract'

interface StreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null
      tool_calls?: Array<{
        index?: number
        id?: string
        function?: { name?: string; arguments?: string }
      }>
    }
  }>
}

interface AnthropicTextBlock {
  type: 'text'
  text: string
}

interface AnthropicToolUseBlock {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}

interface AnthropicToolResultBlock {
  type: 'tool_result'
  tool_use_id: string
  content: string
}

interface AnthropicImageBlock {
  type: 'image'
  source: { type: 'base64'; media_type: string; data: string }
}

type AnthropicContentBlock = AnthropicTextBlock | AnthropicToolUseBlock | AnthropicToolResultBlock | AnthropicImageBlock

interface AnthropicMessage {
  role: 'user' | 'assistant'
  content: AnthropicContentBlock[]
}

interface AnthropicStreamEvent {
  type?: 'message_start' | 'content_block_start' | 'content_block_delta' | 'content_block_stop' | 'message_delta' | 'message_stop' | 'ping' | 'error'
  index?: number
  content_block?: { type?: string; id?: string; name?: string }
  delta?: {
    type?: 'text_delta' | 'input_json_delta' | 'thinking_delta' | 'signature_delta'
    text?: string
    partial_json?: string
    stop_reason?: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use'
  }
  error?: { type?: string; message?: string }
}

const parseToolArguments = (input: string): Record<string, unknown> => {
  if (!input.trim()) return {}
  const parsed: unknown = JSON.parse(input)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Tool arguments must be a JSON object.')
  }
  return parsed as Record<string, unknown>
}

/** The part of the conversation this turn may send. Keeps tool calls and their results together. */
const fittedHistory = (request: EngineTurnRequest): StoredWireMessage[] => {
  const fitted = fitToBudget(
    request.history as unknown as readonly WireMessageLike[],
    request.budgetTokens,
    request.budgetChars
  )
  return fitted.messages as unknown as StoredWireMessage[]
}

/**
 * The history the provider can actually take: image parts removed when the model cannot read them.
 *
 * The user turn keeps its words and gains a sentence saying a picture was withheld. Dropping the text
 * too would leave a message the model cannot connect to the conversation; dropping the notice is what
 * makes a model describe a screenshot it never saw.
 */
export const withoutUnsupportedImages = (
  history: readonly StoredWireMessage[],
  supportsImages: boolean
): readonly StoredWireMessage[] => {
  if (supportsImages) return history
  return history.map((message) => {
    if (message.role !== 'user' || (message.images?.length ?? 0) === 0) return message
    const { images: _images, ...rest } = message
    return { ...rest, content: `${message.content}\n\n${OMITTED_IMAGE_NOTICE}` }
  })
}

/** The MaaS relay's 400 for a payload it cannot decode. The rest of the sentence is not stable. */
export const isImageRejection = (error: unknown): boolean =>
  error instanceof Error && /invalid base64 image_url/i.test(error.message)

export const createDirectEngine = (provider: ProviderConfig): AgentEngine => {
  return {
    id: 'direct',
    listModels: async () => {
      const discovered = await discoverProviderModels(provider)
      const known = withConfiguredModel(provider.model, undefined, DIRECT_EFFORT_LEVELS)
      return withConfiguredModel(
        provider.model,
        inheritCapabilities(known, discovered),
        DIRECT_EFFORT_LEVELS
      )
    },
    completeTurn: async (request: EngineTurnRequest): Promise<EngineTurnResult> => {
      const startedAt = Date.now()
      const history = fittedHistory(request)
      const send = async (
        messages: readonly StoredWireMessage[]
      ): Promise<EngineTurnResult> => {
        const content =
          provider.protocol === 'anthropic-messages'
            ? await streamAnthropic(provider, request, messages)
            : await streamOpenAi(provider, request, messages)
        return { content: content.content, toolCalls: content.toolCalls, startedAt }
      }
      try {
        return await send(withoutUnsupportedImages(history, provider.supportsImages))
      } catch (error) {
        // The setting can be wrong - a relay in front of the provider may know the model better than
        // its user does. A rejected base64 payload gets one more attempt with every image removed;
        // retrying when there was nothing to remove would send the same request and fail again.
        const carriedImages = history.some(
          (message) => message.role === 'user' && (message.images?.length ?? 0) > 0
        )
        if (!isImageRejection(error) || !carriedImages) throw error
        return send(withoutUnsupportedImages(history, false))
      }
    }
  }
}

const failureText = async (response: Response): Promise<string> =>
  (await response.text().catch(() => '')) || response.statusText

/**
 * A rejected response, as the two facts the renderer needs.
 *
 * The message is kept for logs and for anything that only knows how to print a string; the structured
 * half is what the panel shows, because it can name the engine, the model, the status and the host
 * beside the engine's own words instead of flattening all of that into `503`.
 */
export class EngineFailureError extends Error {
  readonly failure: EngineFailure
  constructor(failure: EngineFailure) {
    super(`Provider returned ${failure.status ?? '?'}: ${failure.engineSay}`)
    this.failure = failure
  }
}

const providerFailure = async (response: Response, model: string): Promise<EngineFailureError> => {
  const engineSay = engineSayOf(await failureText(response))
  return new EngineFailureError({
    code: classifyEngineSay(engineSay),
    status: response.status,
    endpointHost: endpointHostOf(response.url),
    model,
    engineSay
  })
}

const streamOpenAi = async (
  provider: ProviderConfig,
  request: EngineTurnRequest,
  history: readonly StoredWireMessage[]
): Promise<{ content: string; toolCalls: PendingToolCall[] }> => {
  const wire: Array<
    | { role: 'system' | 'tool'; content: string; tool_call_id?: string }
    | {
        role: 'user'
        content:
          | string
          | Array<
              | { type: 'text'; text: string }
              | { type: 'image_url'; image_url: { url: string } }
            >
      }
    | { role: 'assistant'; content: string | null; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> }
  > = [
    { role: 'system', content: request.systemPrompt },
    ...history.map((message) => {
      if (message.role === 'user') {
        if (message.images === undefined || message.images.length === 0) {
          return { role: 'user' as const, content: message.content }
        }
        return {
          role: 'user' as const,
          content: [
            { type: 'text' as const, text: message.content },
            ...message.images.map((image) => ({
              type: 'image_url' as const,
              image_url: { url: `data:${image.mediaType};base64,${image.data}` }
            }))
          ]
        }
      }
      if (message.role === 'assistant') {
        return {
          role: 'assistant' as const,
          content: message.content || null,
          ...(message.toolCalls && message.toolCalls.length > 0
            ? {
                tool_calls: message.toolCalls.map((call) => ({
                  id: call.id,
                  type: 'function' as const,
                  function: { name: call.name, arguments: call.arguments }
                }))
              }
            : {})
        }
      }
      return {
        role: 'tool' as const,
        tool_call_id: message.toolCallId,
        content: message.content
      }
    })
  ]

  const response = await fetch(providerEndpoint(provider.baseUrl, 'openai-chat'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(provider.apiKey ? { authorization: `Bearer ${provider.apiKey}` } : {})
    },
    body: JSON.stringify({
      model: request.model,
      messages: wire,
      tools: request.tools.map((tool) => ({ type: 'function', function: tool })),
      tool_choice: 'auto',
      stream: true
    }),
    signal: request.signal
  })

  if (!response.ok) throw await providerFailure(response, request.model)
  if (!response.body) throw new Error('The provider returned no response stream.')

  let content = ''
  const calls = new Map<number, PendingToolCall>()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (!payload || payload === '[DONE]') continue
          const parsed = JSON.parse(payload) as StreamChunk
          const delta = parsed.choices?.[0]?.delta
          if (!delta) continue

          if (delta.content) {
            content += delta.content
            request.onText(delta.content)
          }

          for (const call of delta.tool_calls ?? []) {
            const index = call.index ?? 0
            const current = calls.get(index) ?? { id: call.id ?? crypto.randomUUID(), name: '', arguments: '' }
            if (call.id) current.id = call.id
            if (call.function?.name) {
              current.name = call.function.name
              // A newly named call starts a fresh argument buffer with some compatible providers.
              if (!calls.has(index)) current.arguments = ''
            }
            if (call.function?.arguments) current.arguments += call.function.arguments
            calls.set(index, current)
          }
        }
        boundary = buffer.indexOf('\n\n')
      }
    }
  } catch (error) {
    if (request.signal.aborted) throw new Error('Stopped by the user.')
    throw error
  } finally {
    reader.releaseLock()
  }

  return { content, toolCalls: [...calls.values()].filter((call) => call.name) }
}

const streamAnthropic = async (
  provider: ProviderConfig,
  request: EngineTurnRequest,
  history: readonly StoredWireMessage[]
): Promise<{ content: string; toolCalls: PendingToolCall[] }> => {
  const response = await fetch(providerEndpoint(provider.baseUrl, 'anthropic-messages'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': provider.apiKey
    },
    body: JSON.stringify({
      model: request.model,
      system: request.systemPrompt,
      messages: anthropicMessages(history),
      max_tokens: 16_384,
      tools: request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters
      })),
      tool_choice: { type: 'auto' },
      stream: true
    }),
    signal: request.signal
  })

  if (!response.ok) throw await providerFailure(response, request.model)
  if (!response.body) throw new Error('The provider returned no response stream.')

  let content = ''
  const blocks = new Map<number, PendingToolCall & { type: 'tool_use' }>()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (!payload) continue
          const event = JSON.parse(payload) as AnthropicStreamEvent

          if (event.type === 'error') {
            throw new Error(event.error?.message || 'The Anthropic-compatible provider returned a stream error.')
          }

          if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use' && event.content_block.id && event.content_block.name) {
            blocks.set(event.index ?? 0, {
              type: 'tool_use',
              id: event.content_block.id,
              name: event.content_block.name,
              arguments: ''
            })
          }

          if (event.type === 'content_block_delta' && event.delta) {
            if (event.delta.type === 'text_delta' && event.delta.text) {
              content += event.delta.text
              request.onText(event.delta.text)
            }
            if (event.delta.type === 'input_json_delta' && event.delta.partial_json) {
              const tool = blocks.get(event.index ?? 0)
              if (tool) tool.arguments += event.delta.partial_json
            }
          }
        }
        boundary = buffer.indexOf('\n\n')
      }
    }
  } catch (error) {
    if (request.signal.aborted) throw new Error('Stopped by the user.')
    throw error
  } finally {
    reader.releaseLock()
  }

  return {
    content,
    toolCalls: [...blocks.values()].map(({ type: _type, id, name, arguments: args }) => ({ id, name, arguments: args }))
  }
}

const anthropicMessages = (history: readonly StoredWireMessage[]): AnthropicMessage[] => {
  const messages: AnthropicMessage[] = []
  const append = (message: AnthropicMessage) => {
    if (message.content.length > 0) messages.push(message)
  }

  for (const entry of history) {
    if (entry.role === 'user') {
      const content: AnthropicContentBlock[] = [{ type: 'text', text: entry.content }]
      for (const image of entry.images ?? []) {
        content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })
      }
      append({ role: 'user', content })
      continue
    }
    if (entry.role === 'assistant') {
      const content: AnthropicContentBlock[] = []
      if (entry.content.trim()) content.push({ type: 'text', text: entry.content })
      for (const call of entry.toolCalls ?? []) {
        content.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: parseToolArguments(call.arguments)
        })
      }
      append({ role: 'assistant', content })
      continue
    }

    const toolResult: AnthropicToolResultBlock = {
      type: 'tool_result',
      tool_use_id: entry.toolCallId,
      content: entry.content
    }
    const last = messages.at(-1)
    if (last?.role === 'user' && last.content.some((block) => block.type === 'tool_result')) {
      last.content.push(toolResult)
    } else {
      append({ role: 'user', content: [toolResult] })
    }
  }
  return messages
}
