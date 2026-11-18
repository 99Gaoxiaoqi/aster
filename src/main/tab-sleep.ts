/**
 * Which background tabs should go to sleep, and what they must come back to.
 *
 * Two things already exist in this app and this module is careful not to duplicate them:
 *
 *   `suspendedUrl` in the tab record is the page a sleeping tab will return to, and `reviveSuspended` loads that
 *   exact url when the tab is looked at again. Sleeping is therefore not "reload the home page later" - it is
 *   "remember this url, then unload the renderer".
 *
 *   `planWake` decides which tabs must wake to make room for a new page. It never sleeps anything by itself.
 *
 * So this module decides only *when idleness justifies a sleep*, and it returns the url to store alongside each
 * id. That is deliberate: if the caller re-derived the url at sleep time from a live `webContents`, a tab that
 * navigated between planning and executing would come back to a different page than the one the person saw - a
 * bug that looks like "the tab forgot where it was".
 *
 * Every tab that is not put to sleep gets a named reason. "0 tabs slept" on its own cannot be told apart from
 * "the planner is broken", which is a failure this codebase has already paid for more than once.
 */

export interface SleepCandidate {
  readonly id: string
  /** The page the tab is on now. Ignored when `suspended` is true. */
  readonly url: string
  readonly suspended: boolean
  readonly pinned: boolean
  readonly active: boolean
  readonly agent: boolean
  /** Epoch milliseconds of the last time a person or an agent looked at this tab. */
  readonly lastActiveAt: number
}

export interface SleepPolicy {
  /** How long a background tab may sit untouched before it is a candidate. */
  readonly idleMs: number
  /** Upper bound per pass, so a sleep pass cannot empty the whole window in one go. */
  readonly maxPerPass: number
  /**
   * Whether agent-owned tabs sleep.
   *
   * Off by default: an agent tab may be in the middle of a task the agent cannot see finished, and unloading it
   * mid-run would look like the page crashed. A person can still close it.
   */
  readonly sleepAgentTabs: boolean
}

export const DEFAULT_SLEEP_POLICY: SleepPolicy = {
  idleMs: 30 * 60_000,
  maxPerPass: 5,
  sleepAgentTabs: false
}

export type SkipReason =
  | 'active'
  | 'pinned'
  | 'already-asleep'
  | 'no-page'
  | 'internal-page'
  | 'agent-tab'
  | 'not-idle-long-enough'
  | 'over-pass-limit'

export interface SleepEntry {
  readonly id: string
  /** Store this as `suspendedUrl`; waking loads exactly this. */
  readonly url: string
}

export interface SleepPlan {
  readonly sleep: SleepEntry[]
  readonly skipped: ReadonlyArray<{ readonly id: string; readonly reason: SkipReason }>
}

/** Pages that have no renderer worth unloading, or that must never be unloaded. */
const isInternal = (url: string): boolean => url === '' || /^(about:|aster:|chrome:|file:|devtools:)/i.test(url)

/**
 * The plan for one pass.
 *
 * Order matters: the least recently used tabs sleep first, so a pass that can only take five tabs takes the five
 * nobody has touched in the longest time. Ties break on id, purely so the output is stable enough to assert on.
 */
export const planSleep = (
  tabs: readonly SleepCandidate[],
  now: number,
  policy: SleepPolicy = DEFAULT_SLEEP_POLICY
): SleepPlan => {
  const skipped: Array<{ id: string; reason: SkipReason }> = []
  const candidates: SleepCandidate[] = []

  for (const tab of tabs) {
    if (tab.suspended) {
      skipped.push({ id: tab.id, reason: 'already-asleep' })
      continue
    }
    if (tab.active) {
      skipped.push({ id: tab.id, reason: 'active' })
      continue
    }
    if (tab.pinned) {
      skipped.push({ id: tab.id, reason: 'pinned' })
      continue
    }
    if (isInternal(tab.url)) {
      // An internal page and an empty url are reported separately from each other because the fixes differ: an
      // empty url means the record is wrong, an internal page means there is simply nothing to sleep.
      skipped.push({ id: tab.id, reason: /^(about:|aster:|chrome:|file:|devtools:)/i.test(tab.url) ? 'internal-page' : 'no-page' })
      continue
    }
    if (tab.agent && !policy.sleepAgentTabs) {
      skipped.push({ id: tab.id, reason: 'agent-tab' })
      continue
    }
    if (now - tab.lastActiveAt < policy.idleMs) {
      skipped.push({ id: tab.id, reason: 'not-idle-long-enough' })
      continue
    }
    candidates.push(tab)
  }

  const sleep = candidates
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, policy.maxPerPass))
    .map((tab) => ({ id: tab.id, url: tab.url }))

  // Everything past the cap is reported with its own reason: it was idle enough, it simply did not fit this pass.
  // Reusing "not idle long enough" would have been a lie about 25 of 30 tabs.
  const chosen = new Set(sleep.map((entry) => entry.id))
  for (const tab of candidates) {
    if (!chosen.has(tab.id)) skipped.push({ id: tab.id, reason: 'over-pass-limit' })
  }

  return { sleep, skipped }
}

/**
 * Whether a planned sleep is still safe to carry out.
 *
 * The gap between planning and executing is where the two bugs would live: the person clicks the tab back into the
 * foreground, or the tab navigates. Re-checking costs one comparison and turns "the page I was reading vanished"
 * into "the plan said no".
 */
export const stillSleepable = (planned: SleepEntry, current: SleepCandidate, policy: SleepPolicy = DEFAULT_SLEEP_POLICY): boolean =>
  !current.suspended &&
  !current.active &&
  !current.pinned &&
  !(current.agent && !policy.sleepAgentTabs) &&
  !isInternal(current.url) &&
  current.url === planned.url
