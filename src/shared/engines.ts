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
/**
 * Coding agents installed on this computer, run as a subprocess with Aster's browser tools as an MCP
 * server. They are absent from the catalog when their command is absent: an engine that cannot run is
 * not a menu row, and there is no "install it from Aster" story to put in its place.
 */
export const CLAUDE_ENGINE = 'claude-code'
export const CODEX_ENGINE = 'codex'

/** The runner a new conversation starts on when it can run. */
export const DEFAULT_ENGINE_ID = PI_ENGINE

/**
 * What a model is told when an image was withheld because its provider setting says it cannot read one.
 *
 * The same sentence is used wherever an image is dropped - the wire mapping and a screenshot tool
 * result - because a model that gets two different descriptions of the same omission will eventually
 * mention both.
 */
export const OMITTED_IMAGE_NOTICE = '[图片已省略：模型不支持图片输入]'

export interface EngineModelInfo {
  id: string
  name: string
  /** Levels the model accepts, in any order; negotiation sorts them on the shared ladder. */
  effortLevels: readonly string[]
  defaultEffort?: string
  /**
   * The model this engine runs when nobody has chosen one.
   *
   * For the in-app runners it is the configured provider model; for a CLI it is the row whose id is
   * `default`. The menu marks it, because "默认" is otherwise an invisible fact - the model a fresh
   * conversation lands on with no way to tell which of the listed rows it is.
   */
  isDefault?: boolean
}

export type EngineState = 'ready' | 'needs-config' | 'unavailable'

/**
 * Why one of this app's own runners cannot start - a code, not a sentence.
 *
 * The settings list has one column for "why it cannot run", and it is meant to hold the engine's own
 * words: a CLI that failed says `claude --version exited with 1 after 111 ms`, and the row quotes it
 * without touching a character. For the two runners that ship inside this app there is no engine to
 * quote - the sentence was ours, printed in English inside a Chinese window, indistinguishable from a
 * CLI's complaint. So our rows say which fact they are and the renderer writes the sentence in the
 * reader's language; a CLI row keeps `reason` verbatim.
 */
export type EngineReasonCode = 'needs-config' | 'runtime-missing'

export interface EngineInfo {
  id: string
  name: string
  state: EngineState
  /** Why it cannot run, in the user's language, when `state` is not ready. */
  reason?: string
  /** Why one of the in-app runners cannot start. Present only where `reason` is not the engine's own words. */
  reasonCode?: EngineReasonCode
  /** The installed CLI's version, when the engine is one. Absent for engines that live in this app. */
  version?: string
  /** Whether the runner can receive composer image attachments at all. */
  supportsImages: boolean
  models: readonly EngineModelInfo[]
}

/** What a conversation remembers about the runner it used last. */
export interface EngineSelection {
  engineId: string
  model: string
  /** The stored preference, not the negotiated level. Omitted means the engine default. */
  effort?: string
}

/** A coding agent CLI found on PATH, with the models its command accepts. */
export interface CliEngineFact {
  id: string
  name: string
  /** Found and answered `--version`; only an available CLI becomes a catalog entry. */
  available: boolean
  version?: string
  reason?: string
  models: readonly EngineModelInfo[]
}

export interface EngineFacts {
  /** The configured model id; it is always offered, even when the provider lists something else. */
  model: string
  hasKey: boolean
  /**
   * Whether Settings says this model accepts image input.
   *
   * A provider block is a model plus an endpoint, so this is a fact about both in-app runners, not
   * about one of them: they talk to the same model. CLIs stay `false` regardless.
   */
  supportsImages: boolean
  /** Whether the pi runtime loaded where the agent runs. */
  piAvailable: boolean
  piProblem?: string
  /** Models the provider reported, per engine. Absent means only the configured model is offered. */
  discovered?: {
    readonly pi?: readonly EngineModelInfo[]
    readonly direct?: readonly EngineModelInfo[]
  }
  /** Coding-agent CLIs probed on this computer; unavailable ones are not offered. */
  cli?: readonly CliEngineFact[]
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

/** The configured model first (if any), then discovered entries, one per id. */
export const withConfiguredModel = (
  configured: string,
  discovered: readonly EngineModelInfo[] | undefined,
  fallbackLevels: readonly string[]
): EngineModelInfo[] => {
  const listed = discovered ?? []
  const seen = new Set<string>()
  const models: EngineModelInfo[] = []
  const configuredModel = modelList(configured, fallbackLevels)[0]
  if (configuredModel !== undefined) {
    // The provider's declaration wins even for the configured id: `/models` is the only place that
    // knows whether this model offers effort levels, and skipping the entry here is what made a
    // declared model show an empty menu.
    const declared = listed.find((entry) => entry.id === configuredModel.id)
    models.push(
      declared === undefined
        ? { ...configuredModel, isDefault: true }
        : {
            id: configuredModel.id,
            name: declared.name.trim() === '' ? configuredModel.name : declared.name,
            effortLevels: declared.effortLevels,
            ...(declared.defaultEffort ? { defaultEffort: declared.defaultEffort } : {}),
            isDefault: true
          }
    )
    seen.add(configuredModel.id)
  }
  for (const entry of listed) {
    if (entry.id.trim() === '' || seen.has(entry.id)) continue
    seen.add(entry.id)
    models.push(entry)
  }
  return models
}

export const engineCatalog = (facts: EngineFacts): EngineInfo[] => {
  const piModels = withConfiguredModel(facts.model, facts.discovered?.pi, PI_EFFORT_LEVELS)
  const directModels = withConfiguredModel(facts.model, facts.discovered?.direct, DIRECT_EFFORT_LEVELS)
  const configured = facts.hasKey && facts.model.trim() !== ''
  const cli = (facts.cli ?? [])
    .filter((entry) => entry.available && entry.models.length > 0)
    .map(
      (entry): EngineInfo => ({
        id: entry.id,
        name: entry.name,
        state: 'ready',
        ...(entry.version ? { version: entry.version } : {}),
        supportsImages: false,
        models: entry.models
      })
    )
  return [
    {
      id: PI_ENGINE,
      name: PI_ENGINE,
      state: !facts.piAvailable ? 'unavailable' : configured ? 'ready' : 'needs-config',
      ...(!facts.piAvailable
        ? { reason: facts.piProblem ?? 'The pi runtime did not load.' }
        : configured
          ? {}
          : { reasonCode: 'needs-config' as const }),
      supportsImages: facts.supportsImages,
      models: piModels
    },
    {
      id: DIRECT_ENGINE,
      name: 'Direct',
      state: configured ? 'ready' : 'needs-config',
      ...(configured ? {} : { reasonCode: 'needs-config' as const }),
      supportsImages: facts.supportsImages,
      models: directModels
    },
    ...cli
  ]
}

export const usableEngines = (engines: readonly EngineInfo[]): EngineInfo[] =>
  engines.filter((engine) => engine.state === 'ready' && engine.models.length > 0)

/**
 * Whether a run can start at all.
 *
 * The composer used to ask "is the built-in provider configured", which answers a different question: a CLI
 * engine on this machine is ready without any key, so that gate told a person who could run a turn that they
 * could not. Ask the catalog instead: it is the one place that knows which runners are usable, and
 * `configured` for the built-in provider is derived from the same facts.
 */
export const canStartRun = (engines: readonly EngineInfo[] | undefined): boolean =>
  engines !== undefined && usableEngines(engines).length > 0

export const engineById = (engines: readonly EngineInfo[], id: string): EngineInfo | undefined =>
  engines.find((engine) => engine.id === id)

/**
 * Why these attachments cannot be sent on this runner, or null when they can.
 *
 * A coding-agent CLI has no image input in this integration. Accepting the attachment there and
 * replacing it with "an image was omitted" is a silent feature loss; the answer is to refuse the
 * send with a sentence that says what to do, before the message enters the transcript.
 */
export const imageInputProblem = (
  engines: readonly EngineInfo[],
  selection: Pick<EngineSelection, 'engineId'> | null,
  imageCount: number
): string | null => {
  if (imageCount <= 0) return null
  const engine = selection === null ? undefined : engineById(engines, selection.engineId)
  if (engine === undefined || engine.supportsImages) return null
  if (engine.id === PI_ENGINE || engine.id === DIRECT_ENGINE) {
    // The model, not the runner, is the reason: switching to the other in-app runner would reach the
    // same endpoint and fail the same way.
    return 'The configured model does not accept image input. Remove the images, or turn on "Model supports images" in Settings › Agent.'
  }
  return `${engine.name} cannot receive image attachments. Remove the images, or switch this conversation to Direct or pi.`
}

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
 * A stored preference resolved against what can run, and whether it is still the stored pair.
 *
 * The distinction is what keeps discovery from overwriting intent: while CLI detection is still
 * running, a conversation stored on Claude resolves to the pi fallback. `matched: false` says "this
 * is a stand-in" so the caller shows it as what runs but does not persist it over the stored pair.
 * A conversation that never chose (`engineId: ''`) is not a stand-in - the first usable pair is its
 * real answer.
 */
export const resolveStoredSelection = (
  engines: readonly EngineInfo[],
  stored: Partial<EngineSelection>
): { selection: EngineSelection | null; matched: boolean } => {
  const selection = resolveSelection(engines, stored)
  const preferred = (stored.engineId ?? '').trim() !== ''
  const matched =
    selection !== null &&
    (!preferred || (selection.engineId === stored.engineId && selection.model === stored.model))
  return { selection, matched }
}

/** The model an engine runs when nobody chose one: its declared default row, else the first it offers. */
export const defaultModelOf = (engine: EngineInfo | undefined): string =>
  (engine?.models.find((model) => model.isDefault) ?? engine?.models[0])?.id ?? ''

/**
 * The pair a new conversation starts on.
 *
 * With a global default engine, the default wins and the open conversation is not consulted - that is
 * the point of the choice, and the second New chat must land there too, not "inherit" its way there
 * from the first one. The model is the last one used on that engine, unless the catalog no longer
 * offers it; then the engine's own default row is the answer, never another engine's model.
 *
 * With no default (`''` - never chosen, including every settings file written before it existed),
 * this returns the inherited pair unchanged, so a new chat keeps the pre-default behaviour exactly.
 *
 * The engine is kept even when it cannot run right now: `selectForChat` turns that into the existing
 * `selectionProvisional` contract, which runs the fallback without writing it over what was asked for.
 */
export const newChatSelection = (
  engines: readonly EngineInfo[],
  defaultEngine: string,
  lastUsed: Readonly<Record<string, string>>,
  inherited: Partial<EngineSelection> | null
): Partial<EngineSelection> | null => {
  const engineId = defaultEngine.trim()
  if (engineId === '') return inherited
  const engine = engineById(engines, engineId)
  const wanted = (lastUsed[engineId] ?? '').trim()
  const model =
    wanted !== '' && engine?.models.some((entry) => entry.id === wanted) ? wanted : defaultModelOf(engine)
  return { engineId, model }
}

// ---------------------------------------------------------------- discovered models

/** A model as a provider listed it: an id, and capabilities where the provider bothered to say. */
export interface DiscoveredModel {
  id: string
  name?: string
  /** Present (even empty) means the provider declared this model's levels; absent means "inherit". */
  effortLevels?: readonly string[]
  defaultEffort?: string
}

/**
 * The family a model id belongs to: lowercase, provider prefix removed, and the snapshot suffix a
 * dated release carries (`-2025-08-07`, `-20250807`) stripped. `gpt-6.1-sol-2025-08-07` and
 * `gpt-6.1-terra` are the same family; `text-embedding-3` is not a reasoning model just because a
 * GPT model is known.
 */
export const modelFamily = (id: string): readonly string[] =>
  id
    .trim()
    .toLowerCase()
    .replace(/^[^/]+\//, '')
    .replace(/[:@].*$/, '')
    .replace(/[-_](?:\d{4}-\d{2}-\d{2}|\d{8})$/, '')
    .split(/[-_.\s]+/)
    .filter((token) => token !== '')

/** Levenshtein distance, cheap enough for the few dozen ids a provider lists. */
const distance = (left: string, right: string): number => {
  const rows = left.length + 1
  const cols = right.length + 1
  const previous = new Array<number>(cols)
  const current = new Array<number>(cols)
  for (let col = 0; col < cols; col += 1) previous[col] = col
  for (let row = 1; row < rows; row += 1) {
    current[0] = row
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1
      current[col] = Math.min(previous[col]! + 1, current[col - 1]! + 1, previous[col - 1]! + cost)
    }
    for (let col = 0; col < cols; col += 1) previous[col] = current[col]!
  }
  return previous[cols - 1]!
}

/**
 * The known model whose id is the closest relative of `id` - the same first family token, then the
 * longest shared prefix, then the smallest edit distance. A different first token is a different
 * family: a vision or embedding model must not borrow the reasoning menu from a chat model.
 */
export const closestKnownModel = (
  known: readonly EngineModelInfo[],
  id: string
): EngineModelInfo | undefined => {
  const tokens = modelFamily(id)
  if (tokens.length === 0) return undefined
  let best: EngineModelInfo | undefined
  let bestScore = Number.NEGATIVE_INFINITY
  for (const candidate of known) {
    const other = modelFamily(candidate.id)
    if (other.length === 0 || other[0] !== tokens[0]) continue
    let shared = 0
    while (shared < other.length && shared < tokens.length && other[shared] === tokens[shared]) shared += 1
    const score =
      shared * 1000 - Math.abs(other.length - tokens.length) * 50 - distance(candidate.id.toLowerCase(), id.toLowerCase())
    if (score > bestScore) {
      best = candidate
      bestScore = score
    }
  }
  return best
}

/**
 * Give each discovered model the capabilities of the closest known model, unless the provider
 * declared them. This is what keeps a model released after this build from silently losing the
 * effort menu or image input its family has: the picker offers what the model can actually do, not
 * just what this version of Aster had heard about.
 */
export const inheritCapabilities = (
  known: readonly EngineModelInfo[],
  discovered: readonly DiscoveredModel[]
): EngineModelInfo[] =>
  discovered.map((model) => {
    const relative = closestKnownModel(known, model.id)
    const effortLevels = model.effortLevels ?? relative?.effortLevels ?? []
    const defaultEffort = model.defaultEffort ?? relative?.defaultEffort
    return {
      id: model.id,
      name: model.name?.trim() || model.id,
      effortLevels,
      ...(defaultEffort ? { defaultEffort } : {})
    }
  })

// ---------------------------------------------------------------- non-conversation work

/**
 * The engine+model a job separate from the conversation runs on: its configured choice when that
 * engine can still run and still offers that model, else the conversation's own pair. A model that
 * disappeared must not become an error the user has to clear before saving a skill works again.
 */
export const resolveJobSelection = (
  engines: readonly EngineInfo[],
  conversation: EngineSelection | null,
  choice: { engineId: string; model: string }
): EngineSelection | null => {
  if (!conversation) return null
  if (choice.engineId === '' || choice.model === '') return conversation
  const engine = engineById(engines, choice.engineId)
  if (!engine || engine.state !== 'ready' || !engine.models.some((model) => model.id === choice.model)) {
    return conversation
  }
  return { engineId: engine.id, model: choice.model }
}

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

// ---------------------------------------------------------------- why the reply is not on the stored pair

/**
 * What the conversation asked for, and what of it could not run - the pair behind
 * `selectionProvisional`.
 *
 * Kept as data rather than a sentence: the panel words it, per language, and the wording changed once
 * already (it used to say "CLI 未就绪" and never named the engine the person had chosen). A boolean
 * could only ever say "not the one you asked for"; the reader needs to know *which* one, and whether
 * the engine is missing, broken, or merely offers a different model now.
 */
export interface FallbackFrom {
  /** The runner the conversation stored. */
  engineId: string
  /** The catalog's name for it, when the catalog still has it. */
  engineName?: string
  /** The model it stored. */
  model: string
  /**
   * `engine-missing`   the catalog does not ship this runner any more (or never detected it)
   * `engine-unavailable` it is in the catalog but cannot run right now (needs config, failed to load)
   * `model-gone`        the runner can run, but the model it stored is no longer offered
   */
  why: 'engine-missing' | 'engine-unavailable' | 'model-gone'
}

/**
 * Which of the three it is, or null when the stored pair is fine and nothing fell back.
 *
 * Three answers, not one, because they lead the reader to three different actions: detect/install,
 * configure/fix the CLI, or pick another model. Collapsing them into "switched" is the failure this
 * exists to prevent - and it is what the boolean alone did.
 *
 * The null case matters as much: a function that always names a cause will name one for a conversation
 * that never fell back, which is a sentence about something that did not happen.
 */
export const fallbackReason = (
  engines: readonly EngineInfo[],
  stored: Pick<FallbackFrom, 'engineId' | 'model'>
): FallbackFrom['why'] | null => {
  if (stored.engineId.trim() === '') return null
  const asked = engineById(engines, stored.engineId)
  if (asked === undefined) return 'engine-missing'
  if (asked.state !== 'ready') return 'engine-unavailable'
  if (!asked.models.some((model) => model.id === stored.model)) return 'model-gone'
  return null
}

/** The stored pair, worded for the panel - catalog name when there is one, the id otherwise. */
export const fallbackFromOf = (
  engines: readonly EngineInfo[],
  stored: Pick<FallbackFrom, 'engineId' | 'model'>
): FallbackFrom | null => {
  const why = fallbackReason(engines, stored)
  if (why === null) return null
  const asked = engineById(engines, stored.engineId)
  return {
    engineId: stored.engineId,
    ...(asked === undefined ? {} : { engineName: asked.name }),
    model: stored.model,
    why
  }
}
