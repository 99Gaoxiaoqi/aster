/**
 * The pi `ModelRuntime` Aster builds for its own provider.
 *
 * One runtime per provider configuration (key/baseUrl/protocol changes rebuild it), created with
 * remote catalog refresh off so it never reaches the network on its own. The provider descriptor
 * mirrors the model shape `engines/pi.ts` already sends: 128k context window, 16k output tokens,
 * image input only when the user's model accepts it, and thinking levels from the shared ladder.
 */
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { Model } from '@earendil-works/pi-ai'
import type { ThinkingLevel } from '@earendil-works/pi-agent-core'
import type { ProviderConfig } from '../../shared/types'
import { normalizeProviderBaseUrl, providerBaseWithoutVersion } from '../../shared/provider-endpoint'
import { loadPiSdk } from './sdk'

export const ASTER_PROVIDER_ID = 'aster'
export const ASTER_MODEL_CONTEXT_WINDOW = 128_000
export const ASTER_MODEL_MAX_TOKENS = 16_384

/** pi's automatic compaction threshold is contextWindow - reserveTokens = 60k tokens. */
export const PI_COMPACTION_THRESHOLD_TOKENS = 60_000
export const PI_COMPACTION_RESERVE_TOKENS = ASTER_MODEL_CONTEXT_WINDOW - PI_COMPACTION_THRESHOLD_TOKENS
export const PI_COMPACTION_KEEP_RECENT_TOKENS = 20_000

export interface AsterPiRuntimePaths {
  /** Optional so background turns can run without a user data directory; the provider key is registered in memory. */
  authPath?: string
  /** null keeps models.json out of the runtime; Aster registers its provider programmatically. */
  modelsPath?: string | null
}

export const asterProviderApi = (protocol: ProviderConfig['protocol']): 'anthropic-messages' | 'openai-completions' =>
  protocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-completions'

/** Same base-URL rule the pi runner already uses: Anthropic drops the version segment, OpenAI keeps it. */
export const asterProviderBaseUrl = (provider: Pick<ProviderConfig, 'baseUrl' | 'protocol'>): string =>
  provider.protocol === 'anthropic-messages'
    ? providerBaseWithoutVersion(provider.baseUrl)
    : normalizeProviderBaseUrl(provider.baseUrl)

const THINKING_LEVELS: readonly ThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** Map Aster's negotiated effort to pi's thinking level; null/unknown means no effort. */
export const asterThinkingLevel = (effort: string | null | undefined): ThinkingLevel =>
  effort !== null && effort !== undefined && (THINKING_LEVELS as readonly string[]).includes(effort)
    ? (effort as ThinkingLevel)
    : 'off'

export const createAsterModelRuntime = async (paths: AsterPiRuntimePaths): Promise<ModelRuntime> => {
  const sdk = await loadPiSdk()
  return sdk.ModelRuntime.create({
    ...(paths.authPath === undefined ? {} : { authPath: paths.authPath }),
    modelsPath: paths.modelsPath ?? null,
    refreshOnCreate: false
  })
}

export const registerAsterProvider = (runtime: ModelRuntime, provider: ProviderConfig): Model<string> => {
  const apiId = asterProviderApi(provider.protocol)
  const baseUrl = asterProviderBaseUrl(provider)
  const input: Array<'text' | 'image'> = provider.supportsImages ? ['text', 'image'] : ['text']
  runtime.registerProvider(ASTER_PROVIDER_ID, {
    name: 'Aster',
    baseUrl,
    apiKey: provider.apiKey,
    api: apiId,
    models: [
      {
        id: provider.model,
        name: provider.model,
        api: apiId,
        baseUrl,
        input,
        reasoning: true,
        contextWindow: ASTER_MODEL_CONTEXT_WINDOW,
        maxTokens: ASTER_MODEL_MAX_TOKENS,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      }
    ]
  })
  const model = runtime.getModel(ASTER_PROVIDER_ID, provider.model)
  if (model === undefined) {
    throw new Error('the pi runtime did not register the Aster model ' + provider.model)
  }
  return model
}

export const createAsterRuntimeForProvider = async (
  provider: ProviderConfig,
  paths: AsterPiRuntimePaths
): Promise<{ runtime: ModelRuntime; model: Model<string> }> => {
  const runtime = await createAsterModelRuntime(paths)
  const model = registerAsterProvider(runtime, provider)
  return { runtime, model }
}
