/**
 * What the agent is doing with a tab, and when a page is allowed to rest.
 *
 * `TabStore` holds the state; this module decides when it changes. Both answers come from pure tables
 * (`shared/agent-presence` for the transitions, `tab-lifecycle` for the sweep), so what is left here is
 * the wiring: read a live record, apply one event, publish what changed, and put idle pages to sleep.
 *
 * The ports are existing objects and methods, not a view built for this module (#178):
 * `store` is the `TabStore` itself, and every callback is a one-line reference to a method the manager
 * already has. `inputHolding` moved here because this module is its only reader and writer; keeping it
 * on the manager would have made it one more field that has to cross the boundary.
 *
 * Two ports are not in the design note's five: `publish` (a sweep that suspended something has to tell
 * the tab strip) and `splitId` (a tab in the split pane counts as one the agent needs). Both were found
 * by reading the seven bodies, and both are already methods or fields on the manager.
 */

import type { BehaviourSettings } from '../shared/types'
import {
  SETTLE_EVENT_ON_STOP,
  next,
  shouldSettleAfterStop,
  type AgentEvent
} from '../shared/agent-presence'
import type { TabRecord } from './tab-record'
import type { TabStore } from './tab-store'
import { SWEEP_POLICY, pickForSweep, type TabSignals } from './tab-lifecycle'
import { INPUT_PROBE } from './input-probe'
import { chooseStop } from './page-hang'

/** The state machine's answer when presence is applied to a tab. */
export interface PresenceResult {
  ok: boolean
  reason?: string
}

/** The answer to the unresponsive dialog. Refusals are values so a click that does nothing can say why. */
export type HangActionResult =
  | { stopped: true; tabId: number }
  | { stopped: false; reason: 'waiting' | 'not-hanging' | 'already-recovered' }

/** Everything this module needs from the manager, each one an existing object, method or field. */
export interface TabPresencePorts {
  /** The window's tabs. The state lives there; this module only reads it and applies events to it. */
  readonly store: TabStore
  /** The current behaviour settings, or null before the app has loaded them. */
  readonly behaviourSource: () => BehaviourSettings | null
  /** Close one tab. Used by the hang dialog's "stop"; the manager owns view destruction. */
  readonly closeTab: (tabId: number) => void
  /** Publish a presence change. The store never publishes. */
  readonly emitPresence: () => void
  /** Redraw the agent overlay after a presence change. */
  readonly refreshAgentOverlay: () => void
  /** Tell the tab strip its records changed, after a sweep suspended a page. */
  readonly publish: () => void
  /** The tab shown beside the active one, or null for one pane. Read at sweep time. */
  readonly splitId: () => number | null
}

export class TabPresence {
  /** Pages that told the probe they hold unsent input. The only per-window state this module owns. */
  private readonly inputHolding = new Set<number>()

  constructor(private readonly ports: TabPresencePorts) {}

  /**
   * Applies one event to one tab and pushes the result.
   *
   * A refusal is returned rather than swallowed: `next()` says why in a code, and a caller that ignores the
   * return value is choosing to lose the information, which is at least a visible choice.
   */
  applyPresence(tabId: number, event: AgentEvent): PresenceResult {
    const current = this.ports.store.presenceOf(tabId) ?? 'idle'
    const result = next(current, event)
    if (!result.ok) return { ok: false, reason: result.code }
    if (result.state !== current) {
      this.ports.store.setPresence(tabId, result.state)
      this.ports.emitPresence()
      this.ports.refreshAgentOverlay()
    }
    return { ok: true }
  }

  /**
   * The round is over because the person stopped it.
   *
   * Without this, a tab whose tool call was cut off keeps saying "Working" forever: the call's promise is the
   * only thing that would have sent `task:finish` or `task:fail`, and a stopped round never resolves it. The
   * event is `session:reset`, not a state written from outside: the table already says a reset abandons a
   * round from `running` and from `awaiting-input`, which is exactly what the person just asked for.
   *
   * States that are already settled are left alone - an error stays readable, and an unread `done` result
   * stays unread - so stopping cannot quietly erase something the person has not looked at yet.
   */
  settlePresenceAfterStop(): number {
    let settled = 0
    for (const tabId of [...this.ports.store.keys()]) {
      const state = this.ports.store.presenceOf(tabId)
      if (state === undefined) continue
      if (!shouldSettleAfterStop(state)) continue
      if (this.applyPresence(tabId, SETTLE_EVENT_ON_STOP).ok) settled += 1
    }
    return settled
  }

  /** The user's answer to the dialog: keep waiting, or end the page. */
  hangAction(op: 'wait' | 'stop'): HangActionResult {
    if (op === 'wait') {
      this.ports.store.waitHang()
      return { stopped: false, reason: 'waiting' }
    }
    const result = chooseStop(this.ports.store.hangState)
    // Closing the tab is the "end it" Chromium offered: the renderer is stuck, so asking it to stop loading is a
    // message it may never process. `closeTab` also clears this same state and republishes null.
    if (result.stopped) this.ports.closeTab(result.tabId)
    return result
  }

  /**
   * Ask every page whether it holds unsent input, and remember the answer per tab.
   *
   * This is the one sleep condition the main process cannot see: it lives in the DOM. Asking on a timer
   * rather than listening means a field the page itself cleared is noticed too - the alternative is a
   * tab pinned open forever by a chat box the page already emptied.
   */
  async refreshInputHolding(): Promise<void> {
    for (const record of this.ports.store.values()) {
      const wc = record.view.webContents
      if (wc.isDestroyed()) continue
      try {
        const holding = (await wc.executeJavaScript(INPUT_PROBE, true)) === true
        if (holding) this.inputHolding.add(record.id)
        else this.inputHolding.delete(record.id)
      } catch {
        // A page that will not answer is not a page holding your input.
        this.inputHolding.delete(record.id)
      }
    }
  }

  /**
   * Unload tabs that have been idle longer than the setting says, and reload them on return.
   *
   * Suspending rather than closing, because closing loses the tab and the user never asked for
   * that. What is lost is what a reload loses: scroll position and unsaved form state. The active
   * tab and any tab the agent is driving are never touched - suspending the page someone is
   * looking at would be a visible bug, and suspending an agent's page would break its work.
   *
   * Called on a timer, so it must be cheap and must do nothing when the setting is off.
   */
  suspendIdleTabs(now: number = Date.now()): number[] {
    const minutes = this.ports.behaviourSource()?.cleanAfterMinutes ?? 30
    if (minutes <= 0) return []

    // The decision is a pure function in `tab-lifecycle`: seven conditions, each with a sentence, rather
    // than a handful of `continue`s here that nobody can enumerate later.
    const ordered = this.orderedForSweep()
    const policy = { ...SWEEP_POLICY, idleMs: minutes * 60_000 }
    const chosen = new Set(
      pickForSweep(
        ordered.map((record, index) => this.signalsFor(record, now, index)),
        now,
        policy
      )
    )

    const suspended: number[] = []
    for (const record of ordered) {
      if (!chosen.has(record.id)) continue
      const url = record.view.webContents.getURL()
      // A blank or internal page has nothing worth keeping loaded; `sleepVerdict` already refuses it,
      // but the url is re-read here because the record's may be the pre-navigation one.
      if (url === '' || url.startsWith('aster://')) continue
      record.suspendedUrl = url
      void record.view.webContents.loadURL('about:blank').catch(() => undefined)
      suspended.push(record.id)
    }
    if (suspended.length > 0) this.ports.publish()
    return suspended
  }

  /** The tabs in the order `pickForSweep` wants them: most recently used first, so rank is the index. */
  private orderedForSweep(): TabRecord[] {
    return [...this.ports.store.values()].sort((left, right) => right.lastActiveAt - left.lastActiveAt)
  }

  /**
   * What the lifecycle rules need to know about one tab.
   *
   * `playing`, `capturing` and `holdsInput` are asked of the page rather than remembered, because they
   * change without an event this process listens to: a video starts, a call ends, a field is emptied by
   * the page itself. They are cheap - two synchronous calls - and this runs once a minute.
   */
  private signalsFor(record: TabRecord, now: number, rank = 0): TabSignals {
    const wc = record.view.webContents
    const alive = !wc.isDestroyed()
    return {
      id: record.id,
      active: record.id === this.ports.store.activeId,
      pinned: record.pinned,
      agent: record.agent,
      agentNeeds: record.agent || this.ports.splitId() === record.id,
      playing: alive ? wc.isCurrentlyAudible() : false,
      muted: record.muted,
      capturing: alive ? wc.isBeingCaptured() : false,
      asking: false,
      holdsInput: this.inputHolding.has(record.id),
      lastActiveAt: record.lastActiveAt,
      rank
    }
  }
}
