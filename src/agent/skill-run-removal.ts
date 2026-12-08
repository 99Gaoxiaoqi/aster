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

/**
 * Wait until the run really is not running any more, or give up.
 *
 * A stop is a request: the engine is aborted, but a tool call can hold the run open for a moment. The
 * person pressed delete, so the wait has a ceiling - past it the removal happens anyway and the record
 * says the stop was only requested. Polling rather than an event because the answer the caller needs is
 * "is `status` still running", which is a value this process owns.
 */
export const settleStop = async (
  isSettled: () => boolean,
  ms: number,
  pollMs = 50
): Promise<'settled' | 'timeout'> => {
  const deadline = Date.now() + ms
  for (;;) {
    if (isSettled()) return 'settled'
    if (Date.now() >= deadline) return 'timeout'
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}
