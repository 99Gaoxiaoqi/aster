/**
 * Resolving the pi model for one conversation and applying a selection change to its live session.
 *
 * Split out of the agent entry point when #236 made conversations independent; the host passes the
 * current provider, engines and catalog at call time so a configure landing later is still honoured.
 */
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { ProviderConfig } from '../../shared/types'
import type { EngineInfo, EngineSelection } from '../../shared/engines'
import { PI_ENGINE, engineById, modelInfoOf } from '../../shared/engines'
import { negotiateEffort } from '../../shared/effort'
import type { AgentEngine } from '../engines/contract'
import type { LivePiSession } from '../chat-runtime'
import { asterThinkingLevel, registerAsterProvider } from './runtime'
import { registerBridgeModel } from './bridges'

export interface LiveModelHost {
  provider(): ProviderConfig | null
  engines(): ReadonlyMap<string, AgentEngine>
  engineCatalog(): readonly EngineInfo[]
  budgetTokens: number
  budgetChars: number
}

export function createLiveModel(host: LiveModelHost) {
  const resolveModelForSelection = async (
    runtime: ModelRuntime,
    selection: EngineSelection,
    conversationId: string
  ): Promise<Model<Api>> => {
    const provider = host.provider()
    if (!provider) throw new Error('Configure a model provider first.')
    const engine = host.engines().get(selection.engineId)
    if (!engine) throw new Error('The selected engine is not available.')
    if (selection.engineId === PI_ENGINE) {
      return registerAsterProvider(runtime, { ...provider, model: selection.model }) as Model<Api>
    }
    return registerBridgeModel(runtime, {
      engine,
      engineId: selection.engineId,
      modelId: selection.model,
      conversationId,
      budgetTokens: host.budgetTokens,
      budgetChars: host.budgetChars,
      supportsImages: provider.supportsImages === true,
      apiKey: 'aster-bridge'
    })
  }

  /** Point an existing AgentSession at a new engine/model, letting the SDK record the change. */
  const applySelectionToLive = async (live: LivePiSession, selection: EngineSelection): Promise<void> => {
    const model = await resolveModelForSelection(live.runtime, selection, live.chatId)
    await live.handle.session.setModel(model)
    const levels = modelInfoOf(host.engineCatalog(), selection)?.effortLevels ?? []
    live.handle.session.setThinkingLevel(asterThinkingLevel(negotiateEffort(selection.effort, levels).effort))
    const engine = engineById(host.engineCatalog(), selection.engineId)
    live.mapper.setEngine(selection.engineId, engine?.name, selection.model)
    live.engineId = selection.engineId
    live.model = selection.model
  }

  return { resolveModelForSelection, applySelectionToLive }
}
