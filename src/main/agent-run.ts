/**
 * What the running agent is doing, for the surfaces that must reflect it (the page's dock, the edge,
 * and later the run-tabs offer). It is deliberately not the agent's transcript: the transcript is
 * per conversation and can be long, while the dock needs one line about now.
 *
 * The tracker owns no timers and no window. Tools report here on their way to the browser, so the
 * account is written where the work happens rather than reconstructed from a renderer's guesses.
 */
import { stepTargetOf, type AgentRunView, type AgentStep } from '../shared/agent-visuals'

export class AgentRunTracker {
  private viewValue: AgentRunView = { active: false, tabId: null, startedAt: 0, step: null }
  /** Tabs this run opened, in order. A closed tab is filtered by the caller, which owns the tab list. */
  private readonly opened = new Set<number>()
  /** Fired when the visible step changes. One sink: index.ts fans it out to every window. */
  onChange: (() => void) | null = null

  begin(now: number): void {
    this.viewValue = { active: true, tabId: null, startedAt: now, step: null }
    this.opened.clear()
    this.onChange?.()
  }

  /** A browser tool is starting. The tab it names becomes the run's tab. */
  noteTool(method: string, params: unknown): void {
    if (!this.viewValue.active) return
    const tabId = numericTabId(params)
    const target = stepTargetOf(params)
    const stepValue: AgentStep = target === undefined ? { tool: method } : { tool: method, target }
    this.viewValue = {
      ...this.viewValue,
      ...(tabId === null ? {} : { tabId }),
      step: stepValue
    }
    this.onChange?.()
  }

  /** A browser tool finished; `open_tab` is the one whose answer names the tab it made. */
  noteResult(method: string, result: unknown): void {
    if (!this.viewValue.active || method !== 'open_tab') return
    const id = recordNumber(result, 'id')
    if (id === null) return
    this.opened.add(id)
    this.viewValue = { ...this.viewValue, tabId: id }
    this.onChange?.()
  }

  /** The tabs this run opened (still only an id list; whether they are open is the manager's fact). */
  openedTabs(): number[] {
    return [...this.opened]
  }

  finish(): void {
    if (!this.viewValue.active) return
    this.viewValue = { ...this.viewValue, active: false, step: null }
    this.onChange?.()
  }

  view(): AgentRunView {
    return this.viewValue
  }
}

function numericTabId(params: unknown): number | null {
  if (typeof params !== 'object' || params === null) return null
  const value = (params as Record<string, unknown>)['tabId']
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

function recordNumber(value: unknown, key: string): number | null {
  if (typeof value !== 'object' || value === null) return null
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'number' && Number.isInteger(field) ? field : null
}
