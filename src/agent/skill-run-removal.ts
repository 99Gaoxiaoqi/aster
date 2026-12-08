/**
 * What removing a skill means for the runs that are using it.
 *
 * Deleting the file while a run reads it produces an ENOENT that arrives at the moment the person has
 * just said "I don't want this" - an error they cannot read and cannot fix. So removal stops its runs
 * first, and the decision of *which* runs is a value here rather than a branch inside the agent:
 *
 * - the turn that is running now, if it is using that skill;
 * - everything queued behind it with the same skill, because those start by reading the same file and a
 *   later failure is the same failure, only harder to connect to the click.
 *
 * The plan is by name: one file, one name. A skill re-created afterwards gets a `-2` suffix, so a stale
 * name cannot match a new skill.
 */
export interface QueuedSkillRun {
  readonly id: string
  readonly skill?: string
}

export interface SkillRemovalPlan {
  readonly stopRunning: boolean
  /** Queue entries to drop, in order. */
  readonly dropped: readonly string[]
}

export const planSkillRemoval = (
  runningSkill: string | null,
  queue: readonly QueuedSkillRun[],
  name: string
): SkillRemovalPlan => ({
  stopRunning: runningSkill === name,
  dropped: queue.filter((item) => item.skill === name).map((item) => item.id)
})

export type SkillStopReason = 'skill-removed' | 'skill-removed-requested' | 'skill-removed-inconsistent'

/**
 * What the record may claim, given how the stop ended.
 *
 * Only one answer means "the run really stopped": `stop()` telling us it did. A ceiling that arrives
 * first, a stop that gave up, a stop that threw - all of them are "we asked", and saying more than that is
 * the dishonesty this lane exists to remove. `nothing-to-stop` is its own case: the plan said this turn
 * was using the skill and the stop said nothing was running, so the two disagree.
 */
export const removalStopReason = (
  outcome: { status: 'stopped' | 'nothing-to-stop' | 'gave-up' } | null,
  threw = false
): SkillStopReason => {
  if (outcome === null || threw || outcome.status === 'gave-up') return 'skill-removed-requested'
  if (outcome.status === 'nothing-to-stop') return 'skill-removed-inconsistent'
  return 'skill-removed'
}
