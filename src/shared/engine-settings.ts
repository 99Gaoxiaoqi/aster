/**
 * Settings › Agent › Engines: one row per runner, each in exactly one state.
 *
 * Four words, and the split between the last two is the point of this file:
 *
 *   ready        the engine can run a turn now
 *   needs-config it exists but has nothing to run (no key/model, or no models listed)
 *   missing      Aster looked for it and did not find it at all
 *   unusable     Aster found it and it will not run - the reason is quoted, untouched
 *
 * "missing" and "unusable" used to collapse into one sentence ("install a CLI"), which is wrong
 * advice for somebody who already installed one and needs to know why it failed. The agent words the
 * reason; this file never rewords it, because two vocabularies for one failure is how a person ends
 * up reading a sentence the code did not mean.
 *
 * The rows are built from the live catalog rather than a hand-written list, except for the CLIs Aster
 * knows how to look for: one of those that appears in no list was not found, and that is a fact only
 * the search can supply - the catalog simply has no row for it.
 */
import type { EngineInfo, EngineReasonCode } from './engines'
import { CLAUDE_ENGINE, CODEX_ENGINE, DIRECT_ENGINE, PI_ENGINE } from './engines'
import { modelRowTag, type EngineModelTag } from './engine-menu'

export type EngineSettingsState = 'ready' | 'needs-config' | 'missing' | 'unusable'

export interface EngineSettingsRow {
  id: string
  /** The catalog's name, or the id for a CLI that was not found (the renderer maps both to a label). */
  name: string
  state: EngineSettingsState
  /** Why it is not ready, verbatim from the agent. Absent for `ready`, and for `missing` (nothing said anything). */
  reason?: string
  /**
   * Why one of the in-app runners is not ready - our own reason, as a code.
   *
   * It travels through this row because the row is what the panel renders: leaving the code behind in
   * the catalog would make the renderer's `reasonCode` branch dead, and a dead branch that compiles is
   * how "we localised it" gets reported without a single Chinese sentence reaching the screen.
   */
  reasonCode?: EngineReasonCode
  /** The installed CLI's version, when the search reported one. */
  version?: string
  /** Why a found CLI could not answer: kept so the row can name the failure in plain words. */
  failure?: 'timeout' | 'exit' | 'no-version'
  /** How many models the engine offers. A ready engine offering none cannot start a turn. */
  models: number
}

/** A CLI that exists on this machine but could not be used; the agent's own shape. */
export interface UnusableEngine {
  id: string
  name: string
  reason: string
  failure?: 'timeout' | 'exit' | 'no-version'
}

/** The CLIs Aster looks for by name. Absent from every answer means "not found", not "not supported". */
export const KNOWN_CLI_ENGINES = [CLAUDE_ENGINE, CODEX_ENGINE] as const

export interface EngineSettingsInput {
  engines?: readonly EngineInfo[] | undefined
  unavailableEngines?: readonly UnusableEngine[] | undefined
  knownClis?: readonly string[] | undefined
}

/**
 * One row per engine the catalog knows, then the CLIs it could not use, then the ones it never found.
 *
 * A `ready` engine with no models is reported as `needs-config`: `usableEngines` already refuses to
 * start a turn on such an engine, so a section that called it "可以使用" would be telling somebody
 * about an engine the composer will not use. This is the one place the section refines the catalog,
 * and it refines it with the catalog's own predicate rather than a second opinion.
 */
export const engineSettingsRows = (input: EngineSettingsInput): EngineSettingsRow[] => {
  const rows: EngineSettingsRow[] = []
  const seen = new Set<string>()
  for (const engine of input.engines ?? []) {
    if (engine.id.trim() === '' || seen.has(engine.id)) continue
    seen.add(engine.id)
    rows.push({
      id: engine.id,
      name: engine.name,
      state:
        engine.state === 'ready'
          ? engine.models.length > 0
            ? 'ready'
            : 'needs-config'
          : engine.state === 'needs-config'
            ? 'needs-config'
            : 'unusable',
      ...(engine.reason === undefined || engine.reason.trim() === '' ? {} : { reason: engine.reason }),
      ...(engine.reasonCode === undefined ? {} : { reasonCode: engine.reasonCode }),
      ...(engine.version === undefined ? {} : { version: engine.version }),
      models: engine.models.length
    })
  }
  for (const entry of input.unavailableEngines ?? []) {
    if (entry.id.trim() === '' || seen.has(entry.id)) continue
    seen.add(entry.id)
    rows.push({
      id: entry.id,
      name: entry.name,
      state: 'unusable',
      ...(entry.reason.trim() === '' ? {} : { reason: entry.reason }),
      ...(entry.failure === undefined ? {} : { failure: entry.failure }),
      models: 0
    })
  }
  for (const id of input.knownClis ?? KNOWN_CLI_ENGINES) {
    if (id.trim() === '' || seen.has(id)) continue
    seen.add(id)
    rows.push({ id, name: id, state: 'missing', models: 0 })
  }
  return rows
}

/** Whether any row can start a turn - the section's one sentence about the whole picture. */
export const anyEngineUsable = (rows: readonly EngineSettingsRow[]): boolean =>
  rows.some((row) => row.state === 'ready')

/**
 * Which half of the card a row belongs to.
 *
 * `builtin` is the two runners that ship inside Aster and share the provider block above; everything
 * else is a program on this computer, started as a subprocess with its own account. Those are the only
 * two ways an engine can exist here, so a future engine lands in one of them rather than in a third
 * group with no copy behind it.
 */
export type EngineSettingsGroupKind = 'builtin' | 'cli'

export interface EngineSettingsGroup {
  kind: EngineSettingsGroupKind
  rows: EngineSettingsRow[]
}

/**
 * The rows split into the card's two sections, in the order the person reads them: ours first (they need
 * no install), then the commands on this computer. An empty group is dropped rather than headed, so a
 * machine with no CLI never shows an empty "on this computer" title.
 */
export const engineSettingsGroups = (rows: readonly EngineSettingsRow[]): EngineSettingsGroup[] => {
  const groups: EngineSettingsGroup[] = [
    { kind: 'builtin', rows: [] },
    { kind: 'cli', rows: [] }
  ]
  for (const row of rows) {
    const kind: EngineSettingsGroupKind = row.id === PI_ENGINE || row.id === DIRECT_ENGINE ? 'builtin' : 'cli'
    groups[kind === 'builtin' ? 0 : 1]!.rows.push(row)
  }
  return groups.filter((group) => group.rows.length > 0)
}

/** One row of an engine's model picker: the id to save, the name to draw, and the one tag it may carry. */
export interface EngineModelChoice {
  id: string
  name: string
  /** From `modelRowTag`, so the settings picker and the composer menu cannot disagree about a row. */
  tag: EngineModelTag | null
}

/**
 * The models one engine offers, ready to draw as a list.
 *
 * The tags come from `modelRowTag` rather than from a second rule: the composer's menu already marks the
 * engine's default row and the model it was last used with, and a settings picker that tagged the same
 * pair differently would be two answers to one question. Blank and repeated ids are dropped - the
 * catalog de-duplicates what it builds, but a CLI's own answer is not ours to trust twice.
 *
 * An engine that is gone from the catalog gives no rows, not another engine's: the click that named it
 * and the catalog it was named against are one render apart.
 */
export const engineModelChoices = (
  engine: EngineInfo | undefined,
  lastUsedModelId: string | undefined
): EngineModelChoice[] => {
  const choices: EngineModelChoice[] = []
  const seen = new Set<string>()
  for (const model of engine?.models ?? []) {
    const id = model.id.trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    choices.push({
      id,
      name: model.name.trim() === '' ? id : model.name,
      tag: modelRowTag(model, lastUsedModelId)
    })
  }
  return choices
}
