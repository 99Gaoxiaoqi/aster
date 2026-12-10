/**
 * The engine's display name, in the composer and the menu.
 *
 * The four runners ship here, so their names are product copy: the two in-app ones read as "Aster"
 * with a qualifier, the two coding agents keep their own names. Anything else falls back to the
 * catalog's name (then the id), so a future engine is never hard-coded into this table - the
 * catalog is the one place that knows what runners exist.
 *
 * `t` is passed in rather than read from a hook: the function stays a pure lookup, so a test can
 * assert the four names without a React tree, and the caller's `t` is the one the rest of the panel
 * already uses.
 */
import { CLAUDE_ENGINE, CODEX_ENGINE, DIRECT_ENGINE, PI_ENGINE } from '../../shared/engines'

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
