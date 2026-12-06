/**
 * What the agent's visual layer shows, as arithmetic rather than as window code.
 *
 * Every rule here answers a question that has a wrong answer which still draws: a glow over a tab the
 * user took over, a dock under a dialog, a dock on a hidden or full-screen window. Those are not
 * exceptions anyone can catch - the screen simply says something untrue - so the decisions live in
 * pure functions a test can reach and the view classes only carry them out.
 */
import type { Rect } from './types'

/** The dock's own numbers: a pill, not a panel. Kept here so the view and its page agree. */
export const AGENT_DOCK = {
  /** The pill, without the shadow room the view adds on both sides. */
  height: 40,
  /** Distance from the page's foot edge. */
  inset: 18,
  /** Shadow room around the pill, inside the view's bounds. */
  margin: 10,
  /** A dock narrower than this is unreadable; below it the page's width wins instead. */
  minWidth: 220,
  maxWidth: 520
} as const

/** One step, as the dock and the panel describe it. `target` is a URL, query or name. */
export interface AgentStep {
  tool?: string
  target?: string
  helper?: string
}

/** What the agent is doing right now, global because a run is not owned by a window. */
export interface AgentRunView {
  active: boolean
  /** The tab its last browser call acted in, or null. */
  tabId: number | null
  startedAt: number
  step: AgentStep | null
}

export type AgentDockMode = 'working' | 'waiting' | 'driving'

/** What the one overlay view draws. Buttons are named as capabilities, not as words. */
export interface AgentDockState {
  tabId: number
  title: string
  url: string
  mode: AgentDockMode
  /** The agent opened the tab and holds it now. */
  own: boolean
  step: AgentStep | null
  canStop: boolean
  canTakeOver: boolean
  canHandBack: boolean
}

export interface DockInput {
  tab: {
    id: number
    title: string
    url: string
    agent: boolean
    agentOwned: boolean
  } | null
  presence: { state: string } | undefined
  run: AgentRunView
  /** Something of the browser's is over the page (Quick Look, a dialog). */
  covered: boolean
}

/**
 * The dock for the page in front, or null.
 *
 * The order is the whole rule: a page the user holds offers Hand back even while a run continues
 * elsewhere; a pending question outranks ordinary work, because that is the state with a button
 * (an answer) that nothing else can offer. A run whose last call was in another tab still shows on
 * the tab it touched, not on whatever happens to be active.
 */
export function dockStateFor(input: DockInput): AgentDockState | null {
  const { tab, presence, run, covered } = input
  if (tab === null || covered) return null
  const base = { tabId: tab.id, title: tab.title, url: tab.url }
  if (tab.agentOwned && !tab.agent) {
    return {
      ...base,
      mode: 'driving',
      own: true,
      step: null,
      canStop: false,
      canTakeOver: false,
      canHandBack: true
    }
  }
  const waiting = presence?.state === 'awaiting-input'
  const workingHere = presence?.state === 'running' || (run.active && run.tabId === tab.id)
  if (!waiting && !workingHere) return null
  // A run's step belongs to the tab it acted in; a tab that merely keeps the run alive has no step.
  const step = run.active && run.tabId === tab.id ? run.step : null
  return {
    ...base,
    mode: waiting ? 'waiting' : 'working',
    own: tab.agent,
    step,
    canStop: tab.agent && run.active,
    canTakeOver: tab.agent,
    canHandBack: false
  }
}

/** The pill's box in window coordinates: centred on the page, inset from its foot. */
export function dockRect(area: Rect, width: number): Rect | null {
  if (area.width < AGENT_DOCK.minWidth) return null
  const measured = Math.max(AGENT_DOCK.minWidth, Math.min(width, AGENT_DOCK.maxWidth))
  const pill = Math.min(measured, area.width - 2 * AGENT_DOCK.margin)
  if (pill <= 0) return null
  return {
    x: Math.round(area.x + (area.width - pill) / 2),
    y: Math.round(area.y + area.height - AGENT_DOCK.inset - AGENT_DOCK.height - AGENT_DOCK.margin),
    width: Math.round(pill),
    height: AGENT_DOCK.height + 2 * AGENT_DOCK.margin
  }
}

/** Whether anything of the agent's may be drawn over the page at all. */
export function overlayVisible(input: {
  windowVisible: boolean
  minimized: boolean
  fullscreen: boolean
  pageHidden: boolean
  covered: boolean
  pageArea: Rect | null
}): boolean {
  return (
    input.windowVisible &&
    !input.minimized &&
    !input.fullscreen &&
    !input.pageHidden &&
    !input.covered &&
    input.pageArea !== null &&
    input.pageArea.width >= AGENT_DOCK.minWidth
  )
}

export type AgentEdgeTone = 'working' | 'waiting'

/** The colours the page's injected stylesheet reads. Values only; no markup reaches a page. */
export const AGENT_EDGE_COLORS: Readonly<Record<AgentEdgeTone, string>> = {
  working: '#5b8cff',
  waiting: '#d98a1f'
}

/**
 * What the page's edge says: the agent is working here (`working`), needs an answer here
 * (`waiting`), or nothing at all. A page the user holds is theirs and carries no glow.
 */
export function edgeToneFor(input: {
  tab: { id: number; agent: boolean; agentOwned: boolean } | null
  presence: { state: string } | undefined
  run: AgentRunView
}): AgentEdgeTone | null {
  const { tab, presence, run } = input
  if (tab === null) return null
  if (tab.agentOwned && !tab.agent) return null
  if (presence?.state === 'awaiting-input') return 'waiting'
  if (presence?.state === 'running') return 'working'
  if (run.active && run.tabId === tab.id && (tab.agent || tab.agentOwned)) return 'working'
  return null
}

/** What a step is about, for the dock's one line: a URL, a query or a name, shortened. */
export function stepTargetOf(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined
  const record = args as Record<string, unknown>
  const value = record['url'] ?? record['query'] ?? record['name'] ?? record['tabId']
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const text = String(value).trim()
  if (text === '') return undefined
  return text.length > 120 ? `${text.slice(0, 119)}…` : text
}
