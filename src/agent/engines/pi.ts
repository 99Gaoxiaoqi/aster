/**
 * The pi runner: model turns through the SDK's `ModelRuntime`.
 *
 * The conversation loop belongs to `AgentSession`; this runner is the `EngineTurn` implementation
 * used by background turns and `delegate` helpers. It keeps the same contract as the direct/CLI
 * runners and delegates wire protocol, tool-call assembly and thinking levels to the SDK.
 */
import type { ProviderConfig } from '../../shared/types'
import { PI_EFFORT_LEVELS, inheritCapabilities, withConfiguredModel } from '../../shared/engines'
import { discoverProviderModels } from '../model-discovery'
import { providerTransportReady } from '../../shared/provider-readiness'
import type { StoredWireMessage } from '../chat-store'
import type { AgentEngine, EngineTurnRequest, EngineTurnResult, PendingToolCall } from './contract'
import { loadPiSdk } from '../pi/sdk'
import {
  ASTER_PROVIDER_ID,
  asterProviderApi,
  asterThinkingLevel,
  createAsterModelRuntime,
  registerAsterProvider,
  type AsterPiRuntimePaths
} from '../pi/runtime'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { Api, Message, Model } from '@earendil-works/pi-ai'

export interface PiSupport {
  available: boolean
  problem?: string
}

let probed: Promise<PiSupport> | null = null

/** Whether the pi SDK loads in this process. The injectable loader is the test seam. */
export const probePiSupport = (load: () => Promise<unknown> = () => loadPiSdk()): Promise<PiSupport> => {
  probed ??= load()
    .then((module) => {
      const candidate = module as { createAgentSession?: unknown; ModelRuntime?: unknown }
      return typeof candidate.createAgentSession === 'function' && typeof candidate.ModelRuntime === 'function'
        ? { available: true }
        : { available: false, problem: 'the pi SDK loaded without createAgentSession/ModelRuntime' }
    })
    .catch((error: unknown) => ({
      available: false,
      problem: error instanceof Error ? error.message : String(error)
    }))
  return probed
}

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

const piMessages = (
  history: readonly StoredWireMessage[],
  api: 'anthropic-messages' | 'openai-completions',
  modelId: string
): Message[] => {
  // The SDK's Message union is narrower than our stored wire rows; every branch below builds a valid member.
  const names = new Map<string, string>()
  for (const entry of history) {
    if (entry.role !== 'assistant') continue
    for (const call of entry.toolCalls ?? []) names.set(call.id, call.name)
  }
  const now = Date.now()
  return history.map((entry): unknown => {
    if (entry.role === 'user') {
      const images = entry.images ?? []
      return {
        role: 'user',
        content:
          images.length === 0
            ? entry.content
            : [
                { type: 'text', text: entry.content },
                ...images.map((image) => ({ type: 'image', data: image.data, mimeType: image.mediaType }))
              ],
        timestamp: now
      }
    }
    if (entry.role === 'assistant') {
      const content: Array<{ type: 'text'; text: string } | { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }> = []
      if (entry.content.trim() !== '') content.push({ type: 'text', text: entry.content })
      for (const call of entry.toolCalls ?? []) {
        content.push({ type: 'toolCall', id: call.id, name: call.name, arguments: parseArguments(call.arguments) })
      }
      return {
        role: 'assistant',
        content,
        api,
        provider: ASTER_PROVIDER_ID,
        model: modelId,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        },
        stopReason: (entry.toolCalls?.length ?? 0) > 0 ? 'toolUse' : 'stop',
        timestamp: now
      }
    }
    return {
      role: 'toolResult',
      toolCallId: entry.toolCallId,
      toolName: names.get(entry.toolCallId) ?? 'tool',
      content: [{ type: 'text', text: entry.content }],
      isError: false,
      timestamp: now
    }
  }) as Message[]
}

const finalText = (message: { content?: Array<{ type?: string; text?: string }> } | undefined, fallback: string): string => {
  if (!message?.content) return fallback
  return message.content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

const finalToolCalls = (message: { content?: Array<{ type?: string; id?: string; name?: string; arguments?: unknown }> } | undefined): PendingToolCall[] =>
  (message?.content ?? []).flatMap((block) =>
    block.type === 'toolCall' && typeof block.id === 'string' && typeof block.name === 'string'
      ? [{ id: block.id, name: block.name, arguments: JSON.stringify(block.arguments ?? {}) }]
      : []
  )

export const createPiEngine = (
  provider: ProviderConfig,
  paths: AsterPiRuntimePaths = { modelsPath: null }
): AgentEngine => {
  let runtimePromise: Promise<ModelRuntime> | null = null
  const runtimeFor = (): Promise<ModelRuntime> => {
    runtimePromise ??= createAsterModelRuntime(paths)
    return runtimePromise
  }

  return {
    id: 'pi',
    listModels: async () => {
      const discovered = await discoverProviderModels(provider)
      const known = withConfiguredModel(provider.model, undefined, PI_EFFORT_LEVELS)
      return withConfiguredModel(provider.model, inheritCapabilities(known, discovered), PI_EFFORT_LEVELS)
    },
    completeTurn: async (request: EngineTurnRequest): Promise<EngineTurnResult> => {
      const startedAt = Date.now()
      if (!providerTransportReady(provider)) {
        throw new Error('Connect a model and key before using the pi runner.')
      }
      const runtime = await runtimeFor()
      const configured = { ...provider, model: request.model }
      const model = registerAsterProvider(runtime, configured) as Model<Api>
      const reasoning = asterThinkingLevel(request.effort)
      const stream = runtime.streamSimple(
        model,
        {
          systemPrompt: request.systemPrompt,
          messages: piMessages(request.history, asterProviderApi(provider.protocol), request.model),
          tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters
          }))
        },
        {
          signal: request.signal,
          maxTokens: 16_384,
          toolChoice: 'auto',
          ...(reasoning === 'off' ? {} : { reasoning })
        }
      )

      let content = ''
      let completed: { content?: Array<{ type?: string; text?: string; id?: string; name?: string; arguments?: unknown }> } | undefined
      try {
        for await (const event of stream) {
          if (event.type === 'text_delta' && event.delta) {
            content += event.delta
            request.onText(event.delta)
          } else if (event.type === 'done') {
            completed = event.message
          } else if (event.type === 'error') {
            throw new Error(event.error?.errorMessage ?? 'The pi runner returned a stream error.')
          }
        }
      } catch (error) {
        if (request.signal.aborted) throw new Error('Stopped by the user.')
        throw error
      }
      return {
        content: finalText(completed, content),
        toolCalls: finalToolCalls(completed),
        startedAt
      }
    }
  }
}
