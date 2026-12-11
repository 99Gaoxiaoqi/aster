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
import type { CliLaunch } from './cli-detect'
import { createDirectEngine } from './engines/direct'
import { createPiEngine, probePiSupport } from './engines/pi'
import { createCliEngine, type CliRuntime } from './engines/cli'

// The contract the runners implement lives next door, in `engines/contract.ts`: the runners need these
// types and this file needs the runners, so keeping them here made the two import each other. Imported
// for use below, and re-exported so every consumer keeps importing them from this path.
import type { AgentEngine, CliHost, EngineSet } from './engines/contract'

export type {
  AgentEngine,
  CliHost,
  EngineSet,
  EngineTurnRequest,
  EngineTurnResult,
  PendingToolCall,
  ToolFunctionSpec
} from './engines/contract'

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
