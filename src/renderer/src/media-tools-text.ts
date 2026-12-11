/**
 * What the "preparing the download tools" line says, as a pure function.
 *
 * Split from the component so it can be tested without a DOM: the interesting part is which of the three
 * answers wins - installing, failed, or silence - and that question does not need React.
 */

import type { MediaToolsState } from '../../shared/media'

export type Say = (key: 'mediaTools.preparing' | 'mediaTools.failed', vars: Record<string, string>) => string

/**
 * What the line says, or `null` for "say nothing".
 *
 * `ready`, and "not installed but not installing", both return `null` on purpose: this line answers "why is
 * this taking so long", and once the answer is "it is not", there is nothing to say.
 */
export const mediaToolsText = (state: MediaToolsState | null, say: Say): string | null => {
  if (state === null) return null
  if (state.installing !== null) {
    const { tool, received, total } = state.installing
    // A server that sends no length leaves `total` at 0. A percentage invented from that never reaches 100,
    // which reads as "stuck" - exactly the impression this line exists to remove.
    const progress =
      total > 0 ? `${Math.min(100, Math.round((received / total) * 100))}%` : `${Math.round(received / 1024)} KB`
    return say('mediaTools.preparing', { tool, progress })
  }
  if (!state.ready && state.error !== undefined && state.error !== '') {
    return say('mediaTools.failed', { reason: state.error })
  }
  return null
}
