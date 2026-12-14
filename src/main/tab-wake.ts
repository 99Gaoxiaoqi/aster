/**
 * Making room for a tab that is about to show a page.
 *
 * The policy lives in `tab-wake-budget` (arithmetic over tab facts) and the view mapping in `wake-tab-view`;
 * this module is the part that touches the page: it asks both, then suspends the tabs the plan named. It lives
 * outside `BrowserManager` because that class is the composition root of the browser, and a function whose
 * whole job is "run this plan against these records" is not part of assembling one (#89, S1).
 *
 * Two decisions are kept exactly as they were when this was a method:
 *
 *   - a tab sitting on `about:blank` or an internal page cannot be suspended: it frees nothing, and storing
 *     its url would make it come back blank, so the next candidate is tried instead of the budget silently
 *     staying over its limit;
 *   - a plan that can only queue is reported out loud, never retried. The caller is a person clicking a tab
 *     or an agent opening one, and both have somewhere to say "no room".
 */

import { Notification } from 'electron'

import { DEFAULT_WAKE_LIMITS, planWake, type WakeTab } from './tab-wake-budget'
import { wakeTabView } from './wake-tab-view'

/**
 * The part of a tab record this module needs: enough to describe it to the planner, and enough to put it to
 * sleep. Structural, so a `TabRecord` fits without the manager exporting its private shape.
 */
export interface WakeRecord {
  readonly id: number
  readonly agent: boolean
  readonly url: string
  readonly pinned: boolean
  readonly lastActiveAt: number
  suspendedUrl: string | null
  readonly view: {
    readonly webContents: {
      isDestroyed(): boolean
      getURL(): string
      loadURL(url: string): Promise<unknown>
    }
  }
}

/**
 * Wake `id` by suspending other tabs, and say which ones slept.
 *
 * `pinnedUrls` is the person's saved strip; a pinned *tab* is a live page with no saved url, so those are
 * taken from the records themselves. Both kinds protect a page.
 */
export const wakeForTab = (id: number, records: Map<number, WakeRecord>, pinnedUrls: readonly string[]): string[] => {
  const all = [...records.values()]
  const pinnedTabUrls = all
    .filter((record) => record.pinned && record.suspendedUrl === null && record.url.trim() !== '')
    .map((record) => record.url)
  const tabs: WakeTab[] = wakeTabView(
    all.map((record) => ({
      id: record.id,
      agent: record.agent,
      suspendedUrl: record.suspendedUrl,
      url: record.url,
      lastActiveAt: record.lastActiveAt
    })),
    [...pinnedUrls, ...pinnedTabUrls]
  )
  const target = tabs.find((tab) => tab.id === String(id))
  // The tab being woken is reported as asleep before the plan runs, because that is the question being asked
  // ("may it wake?") - and `already-awake` is an answer, not a failure.
  if (target !== undefined) target.awake = false
  const plan = planWake(tabs, String(id), DEFAULT_WAKE_LIMITS)

  if (plan.outcome !== 'wake') {
    const why =
      plan.outcome === 'queue'
        ? '没有可以休眠的标签腾出名额：固定标签和正在使用的标签都不能动'
        : plan.reason === 'already-awake'
          ? '这个标签已经是活的'
          : '这个标签已经不在了'
    console.warn(`[wake] tab #${id} could not be woken: ${why}`)
    if (plan.outcome === 'queue' && Notification.isSupported()) {
      new Notification({ title: '这个标签暂时打不开', body: why }).show()
    }
    return []
  }

  const slept: string[] = []
  const skipped: string[] = []
  const candidates = [...plan.suspend]
  // `planWake` spends a slot per victim; a victim that cannot actually be put to sleep frees nothing, so the
  // next candidate is tried rather than the budget staying over its limit.
  const fallback = tabs
    .filter((tab) => tab.awake && tab.id !== String(id) && !tab.pinned)
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt)
    .map((tab) => tab.id)
  for (const victimId of [...candidates, ...fallback]) {
    if (slept.length >= plan.suspend.length) break
    if (slept.includes(victimId)) continue
    const record = records.get(Number(victimId))
    if (!record || record.suspendedUrl !== null) continue
    const url = record.view.webContents.isDestroyed() ? '' : record.view.webContents.getURL()
    if (url === '' || url === 'about:blank' || url.startsWith('aster://')) {
      skipped.push(victimId)
      continue
    }
    record.suspendedUrl = url
    void record.view.webContents.loadURL('about:blank').catch(() => undefined)
    slept.push(victimId)
  }
  if (skipped.length > 0) {
    console.warn(`[wake] ${skipped.length} planned victim(s) had nothing to suspend: ${skipped.join(', ')}`)
  }
  if (slept.length > 0) console.log(`[wake] suspended ${slept.length} tab(s) to make room for #${id}`)
  return slept
}
