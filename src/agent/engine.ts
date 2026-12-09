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
import type { EngineInfo, EngineModelInfo } from '../shared/engines'
import {
  DIRECT_ENGINE,
  PI_ENGINE,
  engineCatalog,
  type EngineFacts
} from '../shared/engines'
import { providerTransportReady } from '../shared/provider-readiness'
import type { ProviderConfig } from '../shared/types'
import type { StoredWireMessage } from './chat-store'
import type { CliLaunch } from './cli-detect'
import { createDirectEngine } from './engines/direct'
import { createPiEngine, probePiSupport } from './engines/pi'
import { createCliEngine, type CliRuntime } from './engines/cli'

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
  /**
   * The conversation this turn belongs to. A runner that keeps state across turns (a CLI session)
   * needs a stable key; the others ignore it.
   */
  conversationId: string
  /** Already negotiated against this model's declaration; null means no effort parameter. */
  effort: string | null
  budgetTokens: number
  /** Characters this turn may send, at most. Trimmed with `budgetTokens`; omitted means the default. */
  budgetChars?: number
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
  /**
   * The models this runner can point at right now. Called after a conversation is configured; the
   * configured model is always included, so a provider that cannot list models costs nothing.
   */
  listModels(): Promise<readonly EngineModelInfo[]>
}

export interface EngineSet {
  engines: Map<string, AgentEngine>
  catalog: EngineInfo[]
  /** The static half the catalog is rebuilt from when discovery answers. */
  facts: EngineFacts
}

/** The catalog with the models discovery returned, per engine. */
export const catalogWithModels = (
  facts: EngineFacts,
  models: ReadonlyMap<string, readonly EngineModelInfo[]>
): EngineInfo[] => {
  const discovered: { pi?: readonly EngineModelInfo[]; direct?: readonly EngineModelInfo[] } = {}
  const pi = models.get(PI_ENGINE)
  const direct = models.get(DIRECT_ENGINE)
  if (pi !== undefined && pi.length > 0) discovered.pi = pi
  if (direct !== undefined && direct.length > 0) discovered.direct = direct
  return engineCatalog({ ...facts, discovered })
}

/** What the CLI runners need from the agent process to expose its tools over MCP. */
export interface CliHost {
  tools: readonly ToolFunctionSpec[]
  /** The tools the turn currently running may execute; the endpoint enforces it per call. */
  allowedTools(): readonly string[]
  setAllowedTools(names: readonly string[]): void
  call(name: string, args: Record<string, unknown>): Promise<unknown>
  /** Where the MCP config files and the bridge script live. */
  runtimeDirectory: string
  bridgePath: string
  execPath: string
  platform: NodeJS.Platform
}

/**
 * Build the runners this process can actually use.
 *
 * The pi runner is probed once per process: its modules are ESM-only, and whether they load in an
 * Electron utility process is not something a type check answers. A failed probe is a catalog entry
 * with a reason, and the direct runner keeps working - the app does not lose its agent because a
 * second runner could not load. CLI engines are present only when their command answered.
 */
export const buildEngineSet = async (
  provider: ProviderConfig,
  piSupport: { available: boolean; problem?: string },
  options: { cli?: readonly CliLaunch[]; cliHost?: CliHost } = {}
): Promise<EngineSet> => {
  const engines = new Map<string, AgentEngine>()
  engines.set(DIRECT_ENGINE, createDirectEngine(provider))
  if (piSupport.available) engines.set(PI_ENGINE, createPiEngine(provider))
  const launches = options.cli ?? []
  const runnableLaunches = options.cliHost === undefined ? [] : launches
  if (options.cliHost !== undefined) {
    for (const launch of launches) {
      if (!launch.fact.available || launch.command === undefined) continue
      const runtime: CliRuntime = {
        id: launch.fact.id,
        command: launch.command,
        models: launch.fact.models
      }
      engines.set(launch.fact.id, createCliEngine(runtime, options.cliHost))
    }
  }
  const facts: EngineFacts = {
    model: provider.model,
    // `hasKey` means "a request can be addressed and authenticated", not "a turn can run": the
    // catalog adds the model check itself. Ask the one function so this cannot drift from it.
    hasKey: providerTransportReady(provider),
    supportsImages: provider.supportsImages === true,
    piAvailable: piSupport.available,
    ...(piSupport.problem ? { piProblem: piSupport.problem } : {}),
    // A CLI without a host would be a catalog row with no engine behind it. Do not offer it at all:
    // "ready" that `engines.get()` cannot answer is the failure P2.11 describes.
    ...(runnableLaunches.length > 0 ? { cli: runnableLaunches.map((launch) => launch.fact) } : {})
  }
  return { engines, catalog: engineCatalog(facts), facts }
}

export const probePiEngine = probePiSupport
