import type { WebContents } from 'electron'
import type { AgentState } from '../shared/agent-presence'
import type { TabGroupInfo } from '../shared/types'
import { HANG_GRACE_MS, applyHangEvent, chooseWait, dialogDue, initialHangState, type HangEvent, type HangState } from './page-hang'
import type { TabRecord } from './tab-record'
import { processIdOf, tabIdOfProcess, tabIdOfWebContents, viewportOf, webContentsOf } from './tab-lookup'

/** What the store tells its owner. The store never publishes; it says what changed and the manager decides. */
export interface TabStoreSink {
  /** A tab's presence record was dropped by `delete` (the tab it described is gone). */
  presenceChanged(): void
  /** The hang state moved: reset by a close, advanced by an event, or the grace timer came due. */
  hangChanged(): void
}

const QUIET: TabStoreSink = { presenceChanged: () => undefined, hangChanged: () => undefined }

/**
 * The window's tabs, and the four invariants that used to be maintained at their call sites.
 *
 * Before #176 every rule below was written where it happened to be needed: `activeId` was assigned in
 * the activate path and again when the active tab closed; `presence` was deleted next to the tab
 * delete in one method and re-set in another; the hang state was reset in a third. Three write points,
 * three places to forget one. They live here now because `set`/`delete`/`clear` are the only ways the
 * map changes, so the invariant has one place to be true.
 *
 * It extends `Map` rather than wrapping one on purpose: six call sites hand the raw map to the pure
 * lookup functions in `tab-lookup.ts` and `tab-wake.ts`, and a wrapper would have made those
 * signatures move for no behavioural gain (#174 §①).
 */
export class TabStore extends Map<number, TabRecord> {
  private activeValue: number | null = null
  private readonly presenceMap = new Map<number, AgentState>()
  private hang: HangState = initialHangState()
  private hangTimer: NodeJS.Timeout | null = null
  private groupsValue: readonly TabGroupInfo[] = []

  constructor(private readonly sink: TabStoreSink = QUIET) {
    super()
  }

  /** Invariant 1: a record's key is its own id. A mismatch would make every lookup disagree with the map. */
  override set(id: number, record: TabRecord): this {
    if (record.id !== id) {
      throw new Error(`TabStore.set: key ${String(id)} does not match record.id ${String(record.id)}`)
    }
    return super.set(id, record)
  }

  /**
   * The one write point for removing a tab, and the reason this class exists: the presence record, the
   * active id and the hang state are all *about* a tab, so they cannot outlive it.
   */
  override delete(id: number): boolean {
    const removed = super.delete(id)
    if (!removed) return false
    if (this.presenceMap.delete(id)) this.sink.presenceChanged()
    if (this.activeValue === id) this.activeValue = null
    if (this.hang.tabId === id) this.resetHang()
    return true
  }

  override clear(): void {
    super.clear()
    if (this.presenceMap.size > 0) {
      this.presenceMap.clear()
      this.sink.presenceChanged()
    }
    this.activeValue = null
    if (this.hang.tabId !== null) this.resetHang()
  }

  /**
   * Reorder the entries without any of `delete`'s side effects.
   *
   * A Map only changes its order by re-inserting, and `delete` + `set` would look like every tab had been
   * closed and reopened: presence dropped, the active tab lost, the hang state reset. The user asked for a
   * different order, not a different set of tabs, so this rebuilds the entries under the base methods and
   * leaves every piece of state alone.
   */
  reorder(ids: readonly number[]): void {
    const byId = new Map(this)
    const ordered: Array<[number, TabRecord]> = []
    for (const id of ids) {
      const record = byId.get(id)
      if (record === undefined) continue
      ordered.push([id, record])
      byId.delete(id)
    }
    for (const entry of byId) ordered.push(entry)
    super.clear()
    for (const [id, record] of ordered) super.set(id, record)
  }

  // ---- invariant 1: activeId is null or a key of this map
  get activeId(): number | null {
    return this.activeValue
  }

  /** Throws rather than silently clearing: a wrong id here is a bug that would otherwise hide. */
  setActive(id: number | null): void {
    if (id !== null && !this.has(id)) {
      throw new Error(`TabStore.setActive: no tab ${String(id)}`)
    }
    this.activeValue = id
  }

  // ---- invariant 2: every presence key is a tab that exists
  presenceOf(id: number): AgentState | undefined {
    return this.presenceMap.get(id)
  }

  setPresence(id: number, state: AgentState): boolean {
    if (!this.has(id)) throw new Error(`TabStore.setPresence: no tab ${String(id)}`)
    if (this.presenceMap.get(id) === state) return false
    this.presenceMap.set(id, state)
    return true
  }

  // ---- invariant 3: at most one hanging tab, advanced by one timer
  get hangState(): Readonly<HangState> {
    return this.hang
  }

  hangEvent(event: HangEvent): void {
    this.hang = applyHangEvent(this.hang, event)
    this.clearHangTimer()
    if (this.hang.phase !== 'hanging' || this.hang.since === null) {
      this.sink.hangChanged()
      return
    }
    const delay = Math.max(0, this.hang.since + HANG_GRACE_MS - event.at)
    this.hangTimer = setTimeout(() => {
      this.hangTimer = null
      if (dialogDue(this.hang, Date.now())) this.sink.hangChanged()
    }, delay)
    this.hangTimer.unref()
  }

  waitHang(): void {
    this.hang = chooseWait(this.hang)
    this.clearHangTimer()
    this.sink.hangChanged()
  }

  private resetHang(): void {
    this.clearHangTimer()
    this.hang = initialHangState()
    this.sink.hangChanged()
  }

  private clearHangTimer(): void {
    if (this.hangTimer !== null) {
      clearTimeout(this.hangTimer)
      this.hangTimer = null
    }
  }

  // ---- invariant 4: groups are replaced whole, never edited
  get groups(): readonly TabGroupInfo[] {
    return this.groupsValue
  }

  replaceGroups(list: readonly TabGroupInfo[]): void {
    this.groupsValue = [...list]
  }

  // ---- the read surface the manager's tab-lookup methods became (#167's segment 6)
  /** A page image, or null when the tab is gone, its renderer is down, or the capture refuses. */
  async capturePage(id: number, width: number): Promise<string | null> {
    const record = this.get(id)
    if (!record || record.view.webContents.isDestroyed()) return null
    try {
      const image = await record.view.webContents.capturePage({ x: 0, y: 0, width, height: Math.round(width * 0.62) })
      return image.isEmpty() ? null : image.toDataURL()
    } catch {
      return null
    }
  }

  webContents(id: number): WebContents | null {
    return webContentsOf(this, id)
  }

  viewportOf(id: number): { width: number; height: number } | null {
    return viewportOf(this, id)
  }

  processIdOf(id: number): number | null {
    return processIdOf(this, id)
  }

  tabIdOfProcess(pid: number): number | null {
    return tabIdOfProcess(this, pid)
  }

  tabIdOfWebContents(contentsId: number): number | null {
    return tabIdOfWebContents(this, contentsId)
  }
}
