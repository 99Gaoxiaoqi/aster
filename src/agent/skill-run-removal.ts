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
