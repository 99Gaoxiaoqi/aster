/**
 * Which engine's models the composer's menu is showing.
 *
 * The menu is three pages deep at most: the open conversation's engine, the list of other usable
 * engines, and one of those engines' models. "The other engines" are a page rather than four groups
 * printed together, so the first screen answers exactly one question - what can this conversation run
 * on right now - instead of asking a person to compare every model of every runner at once.
 *
 * `engineId: null` means "the open conversation's engine", not "no engine": the page is rendered from
 * `agent.engineId`, which follows the conversation rather than the global default.
 */
import { engineById, usableEngines, type EngineInfo, type EngineModelInfo } from './engines'

export type EngineMenuPage =
  /** One engine's model list; `null` is the engine the open conversation runs on. */
  | { kind: 'models'; engineId: string | null }
  /** The engines offered after 「换个引擎」; never the current one. */
  | { kind: 'engines' }

/** Opening the menu always starts on the model list a person came for. */
export const FIRST_ENGINE_MENU_PAGE: EngineMenuPage = { kind: 'models', engineId: null }

/**
 * The engine whose models this page renders, or undefined on the engine picker.
 *
 * A page that names an engine the catalog no longer has renders no rows rather than borrowing another
 * engine's list: the click that named it and the catalog it named it against are one render apart, and
 * showing the wrong runner's models is the one mistake this menu must not make.
 */
export const menuModelsEngine = (
  engines: readonly EngineInfo[],
  currentEngineId: string | undefined,
  page: EngineMenuPage
): EngineInfo | undefined =>
  page.kind === 'models' ? engineById(engines, page.engineId ?? currentEngineId ?? '') : undefined

/**
 * The engines 「换个引擎」 may offer: usable now, and never the one already on screen.
 *
 * A `needs-config` or unavailable engine has nothing to pick, and its reason belongs to Settings; the
 * menu listing it as a row would be a second, worse copy of that section.
 */
export const menuOtherEngines = (
  engines: readonly EngineInfo[],
  currentEngineId: string | undefined
): EngineInfo[] => usableEngines(engines).filter((engine) => engine.id !== currentEngineId)

/** The one tag a model row may carry, if any. */
export type EngineModelTag = 'default' | 'last'

/**
 * The single tag a model row shows, or null.
 *
 * At most one tag per row, and the engine's own default row never takes 「上次」. The default row is
 * where a click already lands, so 「上次」 there says nothing a person can act on - and on a CLI whose
 * default model is named 「默认」 it reads as two tags stacked on one name. Rows that are not the
 * default keep 「上次」: it is what tells one of several non-default models apart.
 */
export const modelRowTag = (
  model: EngineModelInfo,
  lastUsedModelId: string | undefined
): EngineModelTag | null => {
  if (model.isDefault === true && model.id !== 'default') return 'default'
  if (lastUsedModelId !== model.id) return null
  // The row that is already the engine's default (either by id or by flag) must not also say 「上次」.
  return model.id === 'default' || model.isDefault === true ? null : 'last'
}
