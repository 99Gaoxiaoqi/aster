/**
 * "Close all the other tabs" as a plan plus a receipt, so it can be undone.
 *
 * Closing tabs is the one destructive action in the tab strip, and the difference between a helpful
 * feature and a data loss is whether the closed tabs can come back. So this module never closes
 * anything: it decides which ids would go, hands back a snapshot of what they contained, and answers
 * whether that snapshot is still undoable.
 *
 * Three decisions:
 *
 *   The active tab is never closed by a bulk clear. "Close others" that also closes the one you are
 *   looking at is not what the words mean, and the user cannot tell from the menu which one it was.
 *
 *   Pinned tabs survive every scope. A pin is the user's explicit "keep this", and a bulk action that
 *   overrides it teaches people not to trust pins.
 *
 *   The snapshot expires. A restore offered five minutes later is a different feature with different
 *   expectations (and a tab that has since navigated would come back stale); 30 seconds is long enough
 *   for "oops" and short enough that nobody expects more.
 *
 * Nothing here imports Electron, and nothing here touches a tab: the caller closes, the caller restores.
 */

export interface ClearTab {
  readonly id: string
  readonly url: string
  readonly title: string
  /** Kept whatever the scope: the user is looking at it. */
  readonly active: boolean
  /** Kept whatever the scope: the user asked for it to stay. */
  readonly pinned?: boolean
  /** Opened by the agent. Kept unless the scope is `everything`. */
  readonly agent?: boolean
}

export type ClearScope = 'others' | 'agent' | 'everything'

/** How long an undo stays available. */
export const UNDO_WINDOW_MS = 30_000

export interface ClearPlan {
  /** Ids to close, in the order they were given. */
  readonly close: readonly string[]
  /** Enough to put them back: url, title and position, not `webContents`. */
  readonly restore: readonly RestoredTab[]
  /** Ids that survived although the scope would have included them, and why. */
  readonly kept: ReadonlyArray<{ readonly id: string; readonly why: 'active' | 'pinned' | 'agent' }>
}

export interface RestoredTab {
  readonly id: string
  readonly url: string
  readonly title: string
  /** Position in the original strip, so undo puts them back where they were rather than at the end. */
  readonly index: number
}

/**
 * Which tabs a clear would remove.
 *
 * `everything` still keeps the active tab and pinned tabs: the scope says how much to clear, not that
 * the rules stop applying. That is a deliberate reading - a "clear everything" that also closes the
 * pinned tab is a different feature and would need its own confirmation.
 */
export const planClear = (tabs: readonly ClearTab[], scope: ClearScope): ClearPlan => {
  const close: string[] = []
  const restore: RestoredTab[] = []
  const kept: Array<{ id: string; why: 'active' | 'pinned' | 'agent' }> = []

  tabs.forEach((tab, index) => {
    if (tab.active) {
      kept.push({ id: tab.id, why: 'active' })
      return
    }
    if (tab.pinned) {
      kept.push({ id: tab.id, why: 'pinned' })
      return
    }
    const included =
      scope === 'everything' || (scope === 'agent' ? tab.agent === true : tab.agent !== true)
    if (!included) {
      // Only `others` can exclude a tab by scope, and the only scope-excluded kind is an agent tab.
      kept.push({ id: tab.id, why: 'agent' })
      return
    }
    close.push(tab.id)
    restore.push({ id: tab.id, url: tab.url, title: tab.title, index })
  })

  return { close, restore, kept }
}

/**
 * Whether the receipt can still be used.
 *
 * Returns `false` for a clock that went backwards as well as for an expired one: a snapshot whose age
 * cannot be established is not one to act on.
 */
export const canUndo = (snapshotAt: number, now: number, windowMs: number = UNDO_WINDOW_MS): boolean => {
  if (!Number.isFinite(snapshotAt) || !Number.isFinite(now)) return false
  const age = now - snapshotAt
  return age >= 0 && age <= windowMs
}
