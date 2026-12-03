/**
 * The engines an Aster conversation can run on.
 *
 * An engine is a runner, not a provider: it owns how one model turn is produced (wire format, tool
 * calls, streaming, effort support), while the provider block in settings owns the endpoint, key and
 * model id. Two runners ship here:
 *
 *   pi      the pi-ai streaming implementation, with its thinking-level negotiation
 *   direct  Aster's own OpenAI Chat Completions / Anthropic Messages runner
 *
 * A conversation stores the pair it used last (`engineId` + `model`), not a global default, because
 * switching mid-conversation is the point: the same transcript continues on the new runner. Which
 * engines exist is a build fact; whether one can run right now is read from `state`, so a runner that
 * cannot load appears with a reason instead of pretending to be selectable and failing on send.
 */
import { EFFORT_LEVELS } from './effort'

export const PI_ENGINE = 'pi'
export const DIRECT_ENGINE = 'direct'

/** The runner a new conversation starts on when it can run. */
export const DEFAULT_ENGINE_ID = PI_ENGINE

export interface EngineModelInfo {
  id: string
  name: string
  /** Levels the model accepts, in any order; negotiation sorts them on the shared ladder. */
  effortLevels: readonly string[]
  defaultEffort?: string
}

export type EngineState = 'ready' | 'needs-config' | 'unavailable'

export interface EngineInfo {
  id: string
  name: string
  state: EngineState
  /** Why it cannot run, in the user's language, when `state` is not ready. */
  reason?: string
  models: readonly EngineModelInfo[]
}

/** What a conversation remembers about the runner it used last. */
export interface EngineSelection {
  engineId: string
  model: string
  /** The stored preference, not the negotiated level. Omitted means the engine default. */
  effort?: string
}

export interface EngineFacts {
  /** The configured model id; both runners currently expose exactly this one model. */
  model: string
  hasKey: boolean
  /** Whether the pi runtime loaded where the agent runs. */
  piAvailable: boolean
  piProblem?: string
}

/**
 * The pi runner supports the thinking levels pi-ai accepts; negotiation clamps to what the endpoint
 * actually honours. The direct runner does not send an effort parameter at all, so it declares none -
 * a model that offers nothing must not show an effort menu whose choice is silently dropped.
 */
export const PI_EFFORT_LEVELS: readonly string[] = EFFORT_LEVELS
export const DIRECT_EFFORT_LEVELS: readonly string[] = []

const modelList = (model: string, effortLevels: readonly string[]): EngineModelInfo[] =>
  model.trim() === '' ? [] : [{ id: model, name: model, effortLevels }]

export const engineCatalog = (facts: EngineFacts): EngineInfo[] => {
  const models = modelList(facts.model, [])
  const configured = facts.hasKey && models.length > 0
  return [
    {
      id: PI_ENGINE,
      name: PI_ENGINE,
      state: !facts.piAvailable ? 'unavailable' : configured ? 'ready' : 'needs-config',
      ...(!facts.piAvailable
        ? { reason: facts.piProblem ?? 'The pi runtime did not load.' }
        : configured
          ? {}
          : { reason: 'Connect a model and key first.' }),
      models: modelList(facts.model, PI_EFFORT_LEVELS)
    },
    {
      id: DIRECT_ENGINE,
      name: 'Direct',
      state: configured ? 'ready' : 'needs-config',
      ...(configured ? {} : { reason: 'Connect a model and key first.' }),
      models: modelList(facts.model, DIRECT_EFFORT_LEVELS)
    }
  ]
}

export const usableEngines = (engines: readonly EngineInfo[]): EngineInfo[] =>
  engines.filter((engine) => engine.state === 'ready' && engine.models.length > 0)

export const engineById = (engines: readonly EngineInfo[], id: string): EngineInfo | undefined =>
  engines.find((engine) => engine.id === id)

/**
 * The engine+model a conversation actually runs with.
 *
 * A stored selection can name an engine that failed to load or a model that was removed from
 * settings. Falling back to the first usable pair - and returning that answer rather than ignoring
 * the difference - is what keeps the header honest: the panel shows what ran, not what was asked for
 * months ago.
 */
export const resolveSelection = (
  engines: readonly EngineInfo[],
  wanted: Partial<EngineSelection>
): EngineSelection | null => {
  const usable = usableEngines(engines)
  const engine = usable.find((entry) => entry.id === wanted.engineId) ?? usable[0]
  if (!engine) return null
  const model = engine.models.find((entry) => entry.id === wanted.model) ?? engine.models[0]
  if (!model) return null
  return {
    engineId: engine.id,
    model: model.id,
    ...(typeof wanted.effort === 'string' && wanted.effort !== '' ? { effort: wanted.effort } : {})
  }
}

/** The model declaration behind a selection, or undefined when it is no longer offered. */
export const modelInfoOf = (
  engines: readonly EngineInfo[],
  selection: Pick<EngineSelection, 'engineId' | 'model'>
): EngineModelInfo | undefined =>
  engineById(engines, selection.engineId)?.models.find((model) => model.id === selection.model)

/**
 * A reply in flight owns the conversation: switching runners mid-answer would either lose the
 * stream or deliver it to a transcript the new runner never saw. The state word is the whole rule.
 */
export const canSwitchEngine = (status: string): boolean => status !== 'running' && status !== 'starting'

export type EngineSwitchPlan =
  | { ok: true; changed: boolean }
  | { ok: false; reason: 'running' | 'unknown-engine' | 'not-ready' | 'unknown-model' }

/**
 * Whether a switch is allowed, and whether it actually moves the conversation to another runner.
 *
 * Model and effort changes on the same runner are allowed while idle but are not an engine switch:
 * only a different runner gets the divider in the transcript, because only a different runner means
 * the previous answer came from somewhere else.
 */
export const planEngineSwitch = (
  engines: readonly EngineInfo[],
  currentEngineId: string | undefined,
  target: { engineId: string; model: string },
  status: string
): EngineSwitchPlan => {
  if (!canSwitchEngine(status)) return { ok: false, reason: 'running' }
  const engine = engines.find((entry) => entry.id === target.engineId)
  if (!engine) return { ok: false, reason: 'unknown-engine' }
  if (engine.state !== 'ready') return { ok: false, reason: 'not-ready' }
  if (!engine.models.some((model) => model.id === target.model)) return { ok: false, reason: 'unknown-model' }
  return { ok: true, changed: currentEngineId !== undefined && currentEngineId !== target.engineId }
}
