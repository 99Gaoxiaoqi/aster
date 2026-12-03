/**
 * Effort levels, and what happens when the requested one is not offered.
 *
 * An engine lists the effort levels each of its models accepts. The user's choice is kept on the
 * conversation, not clamped at the control: switching to a model that offers fewer levels must not
 * silently rewrite the stored preference, because switching back has to restore it. The downgrade
 * happens per request, in `negotiateEffort`, and the result is reported so the panel can say that the
 * answer was produced at a lower effort instead of pretending nothing changed.
 *
 * The ladder is ordered from least to most thinking. "Nearest supported" means the closest level at
 * or below the request: asking for `high` from a model that offers low/medium runs at `medium`, never
 * `max`, because paying more than asked is not a downgrade. When every supported level is above the
 * request, the lowest supported level is used and the adjustment is still reported.
 */
export const EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export type EffortLevel = (typeof EFFORT_LEVELS)[number]

export const isKnownEffort = (value: unknown): value is EffortLevel =>
  typeof value === 'string' && (EFFORT_LEVELS as readonly string[]).includes(value)

export interface EffortDecision {
  /** The level to send, or null when the model takes no effort parameter. */
  effort: EffortLevel | null
  /** True when a known request was replaced by a supported level. */
  adjusted: boolean
  /** True when the request could not be honoured at all (unknown level, or no levels offered). */
  ignored: boolean
}

const supportedRank = (level: EffortLevel): number => EFFORT_LEVELS.indexOf(level)

/**
 * Resolve a stored request against a model's declaration.
 *
 * Unknown strings are not passed through: an engine that received `turbo` would either send it to a
 * provider as-is (a 400) or silently drop it, and both look like the choice was applied. They are
 * reported as ignored instead, and the UI keeps showing the stored value as a label.
 */
export const negotiateEffort = (
  requested: string | null | undefined,
  supported: readonly string[]
): EffortDecision => {
  if (requested === null || requested === undefined || requested === '') {
    return { effort: null, adjusted: false, ignored: false }
  }
  const offered = supported.filter(isKnownEffort).sort((a, b) => supportedRank(a) - supportedRank(b))
  if (offered.length === 0) return { effort: null, adjusted: false, ignored: true }
  if (!isKnownEffort(requested)) return { effort: null, adjusted: false, ignored: true }
  if (offered.includes(requested)) return { effort: requested, adjusted: false, ignored: false }

  const wanted = supportedRank(requested)
  let chosen = offered[0]!
  for (const level of offered) {
    if (supportedRank(level) <= wanted) chosen = level
  }
  return { effort: chosen, adjusted: chosen !== requested, ignored: false }
}

/**
 * A key for the localized label of a known level.
 *
 * Unknown values deliberately have no key: the panel renders the raw string in a chip rather than
 * guessing that `turbo` means "high". A label invented for an unknown id is a claim about a setting
 * the app does not understand.
 */
export const effortLabelKey = (effort: string): string | null =>
  isKnownEffort(effort) ? `effort.${effort}` : null
