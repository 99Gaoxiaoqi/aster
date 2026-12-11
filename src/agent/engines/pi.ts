/**
 * The pi runner: model turns through `@earendil-works/pi-ai`'s streaming adapters.
 *
 * This is a second implementation, not a rename of the direct one. pi-ai normalizes both wire
 * protocols, assembles tool calls, and applies thinking levels; the conversation above still owns the
 * transcript, tool execution and stop. The provider block in settings (endpoint, key, model) is the
 * same one the direct runner uses, so switching runners does not require a second sign-in.
 *
 * The package is ESM-only. It is imported lazily, once per turn decision, and the probe below is what
 * lets the catalog say "not available here" instead of failing on the first send.
 */
import type { ProviderConfig } from '../../shared/types'
import {
  normalizeProviderBaseUrl,
  providerBaseWithoutVersion
} from '../../shared/provider-endpoint'
import { PI_EFFORT_LEVELS, inheritCapabilities, withConfiguredModel } from '../../shared/engines'
import { discoverProviderModels } from '../model-discovery'
import { providerTransportReady } from '../../shared/provider-readiness'
import { fitToBudget, type WireMessageLike } from '../context-budget'
import type { StoredWireMessage } from '../chat-store'
import type { AgentEngine, EngineTurnRequest, EngineTurnResult, PendingToolCall } from './contract'

export interface PiSupport {
  available: boolean
  problem?: string
}

interface PiEvent {
  type: string
  delta?: string
  message?: {
    content?: Array<{ type?: string; text?: string; id?: string; name?: string; arguments?: unknown }>
    errorMessage?: string
  }
  error?: { errorMessage?: string }
}

interface PiModels {
  createModels(options?: unknown): {
    setProvider(provider: unknown): void
    streamSimple(model: unknown, context: unknown, options?: unknown): AsyncIterable<PiEvent>
  }
  createProvider(input: unknown): unknown
}

interface PiApi {
  stream: unknown
  streamSimple: unknown
}

export interface PiModules {
  models: PiModels
  api: PiApi
}

/**
 * Static imports cannot work here: the package is ESM-only while the agent bundle is CommonJS, so a
 * top-level `import` fails before this process starts. The probe below exists because that boundary
 * is real, not stylistic.
 */
const loadDefault = async (): Promise<PiModules> => {
  const [models, openai] = await Promise.all([
    import('@earendil-works/pi-ai/models'),
    import('@earendil-works/pi-ai/api/openai-completions')
  ])
  return {
    // The modules are typed generically; the engine only needs the four entry points below.
    models: models as unknown as PiModels,
    api: { stream: openai.stream, streamSimple: openai.streamSimple }
  }
}

let probed: Promise<PiSupport> | null = null

/**
 * Whether the pi runtime loads in this process.
 *
 * One answer per process: the import either works where the agent runs or it does not, and asking
 * again on every settings read would pay the failure every time. The injectable loader is the test
 * seam - the real rule is about a package that is absent from a test tree.
 */
export const probePiSupport = (
  load: () => Promise<unknown> = () => import('@earendil-works/pi-ai/models')
): Promise<PiSupport> => {
  probed ??= load()
    .then((module) => {
      const candidate = module as { createModels?: unknown; createProvider?: unknown }
      return typeof candidate.createModels === 'function' && typeof candidate.createProvider === 'function'
        ? { available: true }
        : { available: false, problem: 'the pi package loaded without createModels/createProvider' }
    })
    .catch((error: unknown) => ({
      available: false,
      problem: error instanceof Error ? error.message : String(error)
    }))
  return probed
}

const usage = (): Record<string, unknown> => ({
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
    // A malformed call from earlier history must not make the whole conversation unusable. pi gets
    // an empty object; the turn is still sent, and the model can correct itself in this round.
    return {}
  }
}

const piMessages = (history: readonly StoredWireMessage[], apiId: string): unknown[] => {
  const names = new Map<string, string>()
  for (const entry of history) {
    if (entry.role !== 'assistant') continue
    for (const call of entry.toolCalls ?? []) names.set(call.id, call.name)
  }
  const now = Date.now()
  return history.map((entry) => {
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
      const content: unknown[] = []
      if (entry.content.trim() !== '') content.push({ type: 'text', text: entry.content })
      for (const call of entry.toolCalls ?? []) {
        content.push({
          type: 'toolCall',
          id: call.id,
          name: call.name,
          arguments: parseArguments(call.arguments)
        })
      }
      return {
        role: 'assistant',
        content,
        api: apiId,
        provider: 'aster',
        model: '',
        usage: usage(),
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
  })
}

const fittedHistory = (request: EngineTurnRequest): StoredWireMessage[] => {
  const fitted = fitToBudget(
    request.history as unknown as readonly WireMessageLike[],
    request.budgetTokens,
    request.budgetChars
  )
  return fitted.messages as unknown as StoredWireMessage[]
}

const finalText = (message: NonNullable<PiEvent['message']> | undefined, fallback: string): string => {
  if (!message?.content) return fallback
  return message.content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

const finalToolCalls = (message: PiEvent['message']): PendingToolCall[] =>
  (message?.content ?? []).flatMap((block) =>
    block.type === 'toolCall' && typeof block.id === 'string' && typeof block.name === 'string'
      ? [{ id: block.id, name: block.name, arguments: JSON.stringify(block.arguments ?? {}) }]
      : []
  )

/**
 * The base URL pi-ai's adapters expect.
 *
 * Its OpenAI adapter follows the OpenAI SDK, whose default base already ends at `/v1`, and appends only
 * `/chat/completions`. Its Anthropic adapter follows the Anthropic SDK, whose base has no version and
 * which appends `/v1/messages` itself. Our stored convention is the OpenAI one, so the Anthropic half
 * gets the base with the version segment removed; otherwise `/api/v1` became `/api/v1/v1/messages`.
 */
export const piBaseUrl = (provider: Pick<ProviderConfig, 'baseUrl' | 'protocol'>): string =>
  provider.protocol === 'anthropic-messages'
    ? providerBaseWithoutVersion(provider.baseUrl)
    : normalizeProviderBaseUrl(provider.baseUrl)

export const createPiEngine = (provider: ProviderConfig): AgentEngine => ({
  id: 'pi',
  listModels: async () => {
    // The configured provider is the only one this runner can reach, so its models are the provider's
    // list. Each unknown one inherits pi's thinking levels from its closest known relative: the family
    // supports them even when the id is newer than this build.
    const discovered = await discoverProviderModels(provider)
    const known = withConfiguredModel(provider.model, undefined, PI_EFFORT_LEVELS)
    return withConfiguredModel(provider.model, inheritCapabilities(known, discovered), PI_EFFORT_LEVELS)
  },
  completeTurn: async (request: EngineTurnRequest): Promise<EngineTurnResult> => {
    const startedAt = Date.now()
    if (!providerTransportReady(provider)) {
      throw new Error('Connect a model and key before using the pi runner.')
    }
    const loaded = await loadDefault()
    const apiId = provider.protocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-completions'
    const api =
      apiId === 'anthropic-messages'
        ? ((await import('@earendil-works/pi-ai/api/anthropic-messages')) as unknown as PiApi)
        : loaded.api
    const model = {
      id: request.model,
      name: request.model,
      api: apiId,
      provider: 'aster',
      baseUrl: piBaseUrl(provider),
      input: ['text', 'image'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      reasoning: PI_EFFORT_LEVELS.length > 0,
      contextWindow: 128_000,
      maxTokens: 16_384
    }
    const models = loaded.models.createModels()
    models.setProvider(
      loaded.models.createProvider({
        id: 'aster',
        name: 'Aster provider',
        baseUrl: model.baseUrl,
        auth: {
          apiKey: {
            name: 'API key',
            resolve: async () => ({ auth: { apiKey: provider.apiKey } })
          }
        },
        models: [model],
        api: { [apiId]: { stream: api.stream, streamSimple: api.streamSimple } }
      })
    )

    const stream = models.streamSimple(
      model,
      {
        systemPrompt: request.systemPrompt,
        messages: piMessages(fittedHistory(request), apiId),
        tools: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters
        }))
      },
      {
        apiKey: provider.apiKey,
        signal: request.signal,
        toolChoice: 'auto',
        maxTokens: 16_384,
        ...(request.effort ? { reasoning: request.effort } : {})
      }
    )

    let content = ''
    let completed: PiEvent['message']
    try {
      for await (const event of stream) {
        if (event.type === 'text_delta' && event.delta) {
          content += event.delta
          request.onText(event.delta)
        } else if (event.type === 'done') {
          completed = event.message
        } else if (event.type === 'error') {
          throw new Error(event.error?.errorMessage ?? event.message?.errorMessage ?? 'The pi runner returned a stream error.')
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
})
