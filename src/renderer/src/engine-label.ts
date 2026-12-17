/**
 * The engine's display name, in the composer and the menu.
 *
 * The four runners ship here, so their names are product copy: the two in-app ones read as "Aster"
 * with a qualifier, the two coding agents keep their own names. Anything else falls back to the
 * catalog's name (then the id), so a future engine is never hard-coded into this table - the
 * catalog is the one place that knows what runners exist.
 *
 * Two labels, on purpose:
 *   - `engineLabel` is the menu's full name (`Aster（默认）`), where there is room for the qualifier.
 *   - `engineShortLabel` is the pill's (`Aster`), because the pill must fit four different strings at
 *     100% - the full name overflows the 182px the composer gives it.
 *
 * `t` is passed in rather than read from a hook: the functions stay pure lookups, so a test can
 * assert the names without a React tree, and the caller's `t` is the one the rest of the panel
 * already uses.
 */
import { CLAUDE_ENGINE, CODEX_ENGINE, DIRECT_ENGINE, PI_ENGINE } from '../../shared/engines'
import { effortLabelKey } from '../../shared/effort'

export function engineLabel(
  engineId: string | undefined,
  engineName: string | undefined,
  t: (key: string) => string
): string {
  switch (engineId) {
    case PI_ENGINE:
      return t('agent.enginePi')
    case DIRECT_ENGINE:
      return t('agent.engineDirect')
    case CLAUDE_ENGINE:
      return t('agent.engineClaude')
    case CODEX_ENGINE:
      return t('agent.engineCodex')
    default:
      return engineName ?? engineId ?? ''
  }
}

/** The pill's name: the same engines, shortened so all four fit at 100%. */
export function engineShortLabel(
  engineId: string | undefined,
  engineName: string | undefined,
  t: (key: string) => string
): string {
  switch (engineId) {
    case PI_ENGINE:
      return t('agent.enginePiShort')
    case DIRECT_ENGINE:
      return t('agent.engineDirectShort')
    case CLAUDE_ENGINE:
      return t('agent.engineClaude')
    case CODEX_ENGINE:
      return t('agent.engineCodex')
    default:
      return engineName ?? engineId ?? ''
  }
}

/**
 * A model's name, with the CLI's own `default` row shown as "默认".
 *
 * The catalog carries the CLI's English name (`Default`) for that row. In a Chinese window the pill
 * would read `Claude Code · Default` while the menu tags the same row 「默认」 - one fact, two
 * spellings, side by side. Only the `default` id is localized: every other name is the engine's own.
 */
export function modelLabel(
  model: { id: string; name: string } | undefined,
  fallback: string,
  t: (key: string) => string
): string {
  if (model?.id === 'default') return t('agent.engineDefaultTag')
  return model?.name ?? fallback
}

/**
 * The one "engine · model" line, shared by the composer pill and the footer.
 *
 * Two places read the same fact, so they are one composition rather than two copies of a template:
 * the footer used to read `settings.provider.model` alone and could name a model the conversation was
 * not running on, one line away from a pill that named the right one.
 *
 * `fallback` is the caller's answer for "there is no model to name yet", and it differs on purpose:
 * the pill keeps showing the configured provider model (the engine is about to land there), while the
 * footer says 未连接. Neither renders a dangling separator - `Aster · ` and ` · x` were never readings,
 * they were the template showing through.
 */
export function engineModelLine(
  engineId: string | undefined,
  engineName: string | undefined,
  model: { id: string; name: string } | undefined,
  modelId: string,
  fallback: string,
  t: (key: string) => string
): string {
  if (modelId === '') return fallback
  const label = modelLabel(model, modelId, t)
  const name = engineShortLabel(engineId, engineName, t)
  return name === '' ? label : `${name} · ${label}`
}

/** A reasoning-effort level in the reader's language, or the raw value when the catalog has no label. */
export function effortLabel(value: string, t: (key: string) => string): string {
  const key = effortLabelKey(value)
  return key === null ? value : t(key)
}
