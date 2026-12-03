/**
 * One model turn, independent of which runner produces it.
 *
 * The conversation owns the transcript, the tool loop and the stop button; an engine owns exactly one
 * thing: turn a neutral request into streamed text and tool calls. That boundary is what makes
 * mid-conversation switching honest - the new runner is handed the same wire history rather than a
 * private session it never had.
 *
 * `EngineTurnRequest.history` is the whole conversation (already budget-trimmed by the caller).
 * `onText` receives deltas in order; the caller decides how they are shown. Tool calls are returned,
 * not executed: execution and confirmation belong to the conversation, so a runner change cannot
 * change what a tool does.
 */
import type { EngineInfo } from '../shared/engines'
import { DIRECT_ENGINE, PI_ENGINE, engineCatalog } from '../shared/engines'
import type { ProviderConfig } from '../shared/types'
import type { StoredWireMessage } from './chat-store'
import { createDirectEngine } from './engines/direct'
import { createPiEngine, probePiSupport } from './engines/pi'

export interface ToolFunctionSpec {
  name: string
  description: string
  parameters: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
    additionalProperties: false
  }
}

export interface PendingToolCall {
  id: string
  name: string
  arguments: string
}

export interface EngineTurnRequest {
  history: readonly StoredWireMessage[]
  systemPrompt: string
  tools: readonly ToolFunctionSpec[]
  model: string
  /** Already negotiated against this model's declaration; null means no effort parameter. */
  effort: string | null
  budgetTokens: number
  signal: AbortSignal
  onText: (delta: string) => void
}

export interface EngineTurnResult {
  content: string
  toolCalls: PendingToolCall[]
  startedAt: number
}

export interface AgentEngine {
  readonly id: string
  completeTurn(request: EngineTurnRequest): Promise<EngineTurnResult>
}

export interface EngineSet {
  engines: Map<string, AgentEngine>
  catalog: EngineInfo[]
}

/**
 * Build the runners this process can actually use.
 *
 * The pi runner is probed once per process: its modules are ESM-only, and whether they load in an
 * Electron utility process is not something a type check answers. A failed probe is a catalog entry
 * with a reason, and the direct runner keeps working - the app does not lose its agent because a
 * second runner could not load.
 */
export const buildEngineSet = async (
  provider: ProviderConfig,
  piSupport: { available: boolean; problem?: string }
): Promise<EngineSet> => {
  const engines = new Map<string, AgentEngine>()
  engines.set(DIRECT_ENGINE, createDirectEngine(provider))
  if (piSupport.available) engines.set(PI_ENGINE, createPiEngine(provider))
  const catalog = engineCatalog({
    model: provider.model,
    hasKey: provider.apiKey.trim() !== '' && provider.baseUrl.trim() !== '',
    piAvailable: piSupport.available,
    ...(piSupport.problem ? { piProblem: piSupport.problem } : {})
  })
  return { engines, catalog }
}

export const probePiEngine = probePiSupport
