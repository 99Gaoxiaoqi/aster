/**
 * Which sentence a stopped run gets.
 *
 * The card used to say one thing for every stop, and for a run stopped because its skill was deleted that
 * thing was false: nobody pressed Stop, and "cancelled" reads like the person changed their mind. Three
 * situations need three sentences, so the choice lives here as a function of the reason and nothing else -
 * the view passes the reason in and this returns a key, which is what makes "these three are different"
 * something a test can assert instead of something a reviewer has to eyeball.
 *
 * `skill-removed-inconsistent` words the same as `skill-removed`: the record disagreed with the run's
 * status, but the skill is gone and the run is not going, so that sentence is still the true one. The
 * anomaly is kept in `state.runStopReason` for whoever counts these, not turned into jargon on the card.
 */
import type { SkillStopReason } from '../../shared/types'

export type StoppedCopyKey = 'runStopped.user' | 'runStopped.skillRemoved' | 'runStopped.skillRemovedRequested'

export const stoppedCopyKey = (reason: SkillStopReason | null | undefined): StoppedCopyKey => {
  if (reason === 'skill-removed' || reason === 'skill-removed-inconsistent') return 'runStopped.skillRemoved'
  if (reason === 'skill-removed-requested') return 'runStopped.skillRemovedRequested'
  return 'runStopped.user'
}

/**
 * The body line under the chip, when there is one.
 *
 * `skill-removed-requested` gets none: the chip already says the stop was requested and the skill is gone,
 * while the only body sentence we have asserts the run *has* stopped - which is the exact claim that case
 * exists to refuse. Saying less there is the honest option; a fourth sentence for it would be a copy
 * decision bigger than this one.
 *
 * `skill-removed-inconsistent` keeps the body, because that run is not going at all: the record disagreed
 * about how it ended, not about whether it had.
 */
export const stoppedBodyKey = (reason: SkillStopReason | null | undefined): 'runCard.cancelledHint' | null =>
  reason === 'skill-removed-requested' ? null : 'runCard.cancelledHint'
