/**
 * How many tabs may hold a live page, and what happens to the rest.
 *
 * Two numbers, and the reason each is a number rather than a preference:
 *
 *   20  pages awake for the whole browser. Past this the machine starts swapping and every tab gets
 *       slower, which reads to a person as "the browser is broken" rather than "too many tabs".
 *   10  of those may belong to the agent. An agent opens tabs faster than anyone watches them, so the
 *       agent gets its own budget instead of spending the user's.
 *   no queue. A wake request that cannot find room is refused immediately, with the reason,
 *       through the caller's own report. There used to be a `hasTimedOut` here, tested and never
 *       called: a queue nobody can see is a delay before the same silence, and a function that
 *       looks like a policy but has no caller is worse than no function at all. Deleted in #73.
 *
 * The policy is deliberately dull: the least recently active tab is the one suspended, a pinned tab is
 * never suspended, and the tab that asked for room is never the one given up. Anything cleverer (sleep
 * by memory use, by domain, by "importance") would be a guess dressed as a policy.
 *
 * Nothing here imports Electron: this is arithmetic over a list of tabs, so it can be tested without a
 * window - which is the only way "which tab got suspended" can be checked at all.
 */

export interface WakeTab {
  readonly id: string
  /** Opened by the agent rather than the person. Agent tabs draw from their own budget. */
  readonly agent: boolean
  /** `true` when the tab currently holds a live page. */
  awake: boolean
  /** Last time the tab was active, used as the eviction order. */
  readonly lastActiveAt: number
  /** Pinned tabs are never suspended: the user said "keep this". */
  readonly pinned?: boolean
}

export interface WakeLimits {
  readonly totalAwake: number
  readonly agentAwake: number
}

export const DEFAULT_WAKE_LIMITS: WakeLimits = {
  totalAwake: 20,
  agentAwake: 10
}

export type WakePlan =
  /** Room was made (or already existed); `suspend` lists the tabs to put to sleep first. */
  | { readonly outcome: 'wake'; readonly wake: string; readonly suspend: readonly string[] }
  /** No tab may be suspended: the request waits, and the caller must report the wait. */
  | { readonly outcome: 'queue'; readonly wake: string; readonly reason: 'no-candidate' }
  /** Nothing will happen, and the reason is one the caller can show. */
  | {
      readonly outcome: 'refuse'
      readonly wake: string
      readonly reason: 'unknown-tab' | 'already-awake' | 'timeout'
    }

const awakeCount = (tabs: readonly WakeTab[], agent: boolean): number =>
  tabs.filter((tab) => tab.awake && tab.agent === agent).length

/** Oldest activity first; ties broken by id so the order is stable rather than "whatever the map gave". */
const byLeastRecent = (a: WakeTab, b: WakeTab): number =>
  a.lastActiveAt === b.lastActiveAt ? a.id.localeCompare(b.id) : a.lastActiveAt - b.lastActiveAt

/**
 * Decide what to do when `id` asks to hold a page.
 *
 * Returns a plan rather than acting: the caller owns the `webContents`, and a module that closes tabs
 * cannot be tested without the very thing the test is trying to prove.
 */
export const planWake = (
  tabs: readonly WakeTab[],
  id: string,
  limits: WakeLimits = DEFAULT_WAKE_LIMITS
): WakePlan => {
  const target = tabs.find((tab) => tab.id === id)
  if (!target) return { outcome: 'refuse', wake: id, reason: 'unknown-tab' }
  if (target.awake) return { outcome: 'refuse', wake: id, reason: 'already-awake' }

  const suspend: string[] = []
  // Work on a copy: each eviction changes the counts the next check reads.
  const working = tabs.map((tab) => ({ ...tab }))
  const sleep = (victim: WakeTab): void => {
    const live = working.find((tab) => tab.id === victim.id)
    if (live) live.awake = false
    suspend.push(victim.id)
  }

  const evictable = (agent: boolean): WakeTab[] =>
    working
      .filter((tab) => tab.awake && tab.agent === agent && !tab.pinned && tab.id !== id)
      .sort(byLeastRecent)

  while (awakeCount(working, true) + awakeCount(working, false) >= limits.totalAwake) {
    const victim = [...evictable(false), ...evictable(true)].sort(byLeastRecent)[0]
    if (!victim) return { outcome: 'queue', wake: id, reason: 'no-candidate' }
    sleep(victim)
  }

  if (target.agent) {
    while (awakeCount(working, true) >= limits.agentAwake) {
      const victim = evictable(true)[0]
      // Suspending a user tab would not free agent budget, so there is nothing to do but wait.
      if (!victim) return { outcome: 'queue', wake: id, reason: 'no-candidate' }
      sleep(victim)
    }
  }

  return { outcome: 'wake', wake: id, suspend }
}

