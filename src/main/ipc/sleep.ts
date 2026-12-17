/**
 * The tab-sleeping IPC family: one channel that plans which tabs to unload, then unloads them.
 *
 * Owns: `aster:sleep:run`. The plan is `tab-sleep.ts` (a leaf: `planSleep` / `stillSleepable`), and the
 * two-phase shape is the contract: the planner's decision is a moment old by the time a tab is
 * unloaded, so every entry is checked again with `stillSleepable` before `sleepTab`.
 *
 * Why these three fields come through the door:
 *   contextOfEvent  the sending window's context, which owns the manager
 *   browser         the fallback manager when the event has no window - a module-level `let`
 *   sendTo          pushes the new tab list to that window when something was unloaded; it is the
 *                   root's window registry talking, not this family's state
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { DEFAULT_SLEEP_POLICY, planSleep, stillSleepable, type SleepPolicy } from '../tab-sleep'
import type { BrowserManager } from '../browser-manager'

/** The slice of the root's `WindowContext` read here. */
interface WindowSlice {
  browser: BrowserManager
}

export interface SleepIpcDeps {
  /** The sending window's context, or null when the event has no window. */
  contextOfEvent: (event: Electron.IpcMainInvokeEvent) => WindowSlice | null
  /** The manager to use when the event has no window. */
  browser: () => BrowserManager | null
  /** Pushes an event to one window's renderer. */
  sendTo: (context: WindowSlice, event: unknown) => void
}

export function registerSleepIpc(deps: SleepIpcDeps): void {
handleIpc('aster:sleep:run', ['shell'], (event, policy?: Partial<SleepPolicy>) => {
  const context = deps.contextOfEvent(event)
  const manager = context?.browser ?? deps.browser()
  if (!manager) return { slept: [], skipped: [], review: [] }
  const merged: SleepPolicy = { ...DEFAULT_SLEEP_POLICY, ...(policy ?? {}) }
  const active = manager.activeTab()
  const candidates = manager.sleepCandidates(active === null ? null : active.id)
  const plan = planSleep(candidates, Date.now(), merged)
  const slept: Array<{ id: string; url: string }> = []
  const skipped = [...plan.skipped]
  const review: Array<{ id: string; why: string }> = []
  for (const entry of plan.sleep) {
    const current = candidates.find((candidate) => candidate.id === entry.id)
    // The second check at execution time: the plan is a moment old, and a tab that came back to the front
    // in between must not be unloaded under the person's cursor.
    if (!current || !stillSleepable(entry, current, merged)) {
      // Not a planner reason: the planner said yes a moment ago. Named here so the outcome can say why the
      // plan and the result differ, which is the difference this app keeps having to make visible.
      skipped.push({ id: entry.id, reason: 'not-idle-long-enough' })
      continue
    }
    if (manager.sleepTab(Number(entry.id), entry.url)) slept.push({ id: entry.id, url: entry.url })
    else skipped.push({ id: entry.id, reason: 'already-asleep' })
  }
  if (slept.length > 0) {
    if (context !== null) {
      deps.sendTo(context, {
        type: 'tabs',
        tabs: manager.listTabs(),
        activeId: manager.activeTab()?.id ?? null,
        groups: manager.listGroups()
      })
    }
  }
  return { slept, skipped, review }
})
}
