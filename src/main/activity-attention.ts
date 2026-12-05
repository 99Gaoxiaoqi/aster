/**
 * How much attention one block got.
 *
 * The number is roughly seconds of the user's attention: time a page was actually
 * in front of them (capped per visit so a forgotten tab cannot buy a write-up)
 * plus what they did. A block below the threshold is kept as trace - it happened,
 * and the Activity log should still show it - but no model is asked to read it.
 */

import type { ActionKind, Actor } from '../shared/activity'

/** Points needed before a block is worth a model write-up. */
export const WRITE_UP_SCORE = 90

/** What an action adds; a search or a selection is worth roughly the time it saves. */
const ACTION_POINTS: Partial<Record<ActionKind, number>> = {
  search: 15,
  select: 20,
  copy: 25,
  submit: 20,
  download: 40,
  bookmark: 40,
  agent_prompt: 40
}

/** At most this much of one visit counts: ten minutes of reading on one page is enough evidence. */
const MAX_VISIT_MS = 10 * 60_000

export function attention(
  visits: readonly { activeMs: number; actor: Actor }[],
  actions: readonly ActionKind[]
): number {
  const reading = visits
    .filter((visit) => visit.actor === 'user')
    .reduce((total, visit) => total + Math.min(visit.activeMs, MAX_VISIT_MS) / 1000, 0)
  return reading + actions.reduce((total, kind) => total + (ACTION_POINTS[kind] ?? 0), 0)
}
