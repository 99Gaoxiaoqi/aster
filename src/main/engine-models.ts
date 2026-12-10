/**
 * The model each engine was last used with.
 *
 * This is memory, not configuration: it feeds the composer menu's last-used tag and nothing else. It
 * never decides which model a chat runs (that is `chat.engineId + chat.model`), so a wrong entry costs
 * a misleading tag, not a wrong run - which is why the rules here look at shape only and never consult
 * the live engine catalog. An engine that has since disappeared keeps a key nobody reads; pruning it
 * would need a catalog this module does not have, and a stale key is invisible in the menu.
 *
 * `{}` is the only empty value. A settings file written before this existed reads back as `{}`, so
 * "never switched" is one state on disk rather than two.
 */
import type { AgentState, EngineModelMap } from '../shared/types'

export const DEFAULT_ENGINE_MODELS: EngineModelMap = {}

/** Ids are provider strings; the cap is a shape bound, not a claim about how long an id may be. */
const MAX_ID_LENGTH = 200

/** Enough for every engine a person could plausibly configure, small enough that a hand-edited file cannot balloon. */
const MAX_ENTRIES = 64

/** Keys a hand-edited JSON file could use to reach an object's prototype instead of an entry. */
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Keeps the pairs that are pairs.
 *
 * A half entry (`''` on either side) is dropped rather than completed: the map means "this engine,
 * this model", and a key with no model would let the menu tag a pair that never ran together. A value
 * that is not a string is not a model id. Unknown shapes - a list, a string, `null` - give the empty
 * map: a settings file that is not this shape is not a source of last-used pairs.
 */
export const sanitizeEngineModels = (raw: unknown): EngineModelMap => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const kept: EngineModelMap = {}
  let count = 0
  for (const [rawId, rawModel] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_ENTRIES) break
    const engineId = rawId.trim().slice(0, MAX_ID_LENGTH)
    if (engineId === '' || RESERVED_KEYS.has(engineId)) continue
    if (typeof rawModel !== 'string') continue
    const model = rawModel.trim().slice(0, MAX_ID_LENGTH)
    if (model === '') continue
    kept[engineId] = model
    count++
  }
  return kept
}

/** The map with one engine's model replaced, leaving every other engine's entry alone. */
export const withEngineModel = (current: EngineModelMap, engineId: string, model: string): EngineModelMap => {
  const id = engineId.trim()
  const chosen = model.trim()
  if (id === '') return { ...current }
  return sanitizeEngineModels({ ...current, [id]: chosen })
}

/** What a switch has to tell this module, and what it may do to the file. */
export interface EngineSwitchHost {
  /** The switch itself. Anything it throws is the caller's to see; nothing is recorded on a rejection. */
  run: () => Promise<AgentState | undefined>
  /** The store, or `null` when there is none (a window closed before settings loaded). */
  models: {
    current: () => EngineModelMap
    record: (engineId: string, model: string) => unknown
  } | null
  /** Tells the shells the file moved, so the menu's tag is not stale until the next window. */
  publish: () => void
}

/**
 * Runs a switch and records the pair it landed on.
 *
 * The order is the point. A refused switch throws out of `run` and this resolves to nothing written -
 * a reply still running, an engine that is not ready, a model that has gone are all "the person asked
 * and it did not happen", and a last-used pair that never ran is worse than no tag at all: it is the
 * menu telling somebody what they did yesterday when they did not.
 *
 * The pair recorded is the one in the returned state, not the request. A switch that lands somewhere
 * else (or not at all - no engine chosen yet, so the state carries none) records what actually became
 * current, which is the only thing a "last used" tag may claim.
 */
export const rememberEngineSwitch = async (host: EngineSwitchHost): Promise<AgentState | undefined> => {
  const state = await host.run()
  const engineId = state?.engineId
  const model = state?.model
  if (host.models === null || engineId === undefined || engineId === '' || model === undefined || model === '') {
    return state
  }
  if (host.models.current()[engineId] === model) return state
  host.models.record(engineId, model)
  host.publish()
  return state
}
