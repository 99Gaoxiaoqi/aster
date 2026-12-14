import type { WebContents } from 'electron'
import type { CreateTabOptions, TabInfo } from '../shared/types'
import { ownerForAgent } from './tab-owner'
import { decideOpenAgentTab, openTabRefusal } from './tab-ownership'

/** How many agent tabs may be open across Aster at once. Not per window: the ceiling is global. */
export const TOTAL_AGENT_TAB_LIMIT = 24

/**
 * The tab as these three methods see it.
 *
 * A narrow view, not `TabRecord`: the module reads `agent` to refuse a tab it did not open, and it
 * needs the webContents to warm the network log and to drive the first navigation. The one write -
 * a navigation that failed marks the tab crashed and tells the tab strip - is a method here rather
 * than a field, so the record's shape stays the manager's business.
 */
export interface AgentTabView {
  readonly id: number
  readonly agent: boolean
  /** Who opened it. The owner quota counts these, so a view without it would read every tab as the user's. */
  readonly owner?: string
  readonly webContents: WebContents
  /** `crashed = true`, `loading = false`, and the tab strip is told. The only write that moves. */
  markLoadFailed(): void
}

/** The tab list, as this module uses it: count the agent tabs, then look one up by id. */
export interface AgentTabList {
  all(): readonly AgentTabView[]
  byId(id: number): AgentTabView | undefined
}

/**
 * What the agent-tab tools need from the manager: ten abilities, and no state.
 *
 * The design note (#169) counted these two ways on purpose, and the difference is not cosmetic: the
 * number of *abilities* is what someone comparing pieces of work needs, while the number of
 * *parameters* is what the constructor signature shows. Both are written here and in the reading:
 * ten abilities, three parameters (the actions, the tab list, the policy), plus the per-owner limit
 * as a plain constructor argument - it is a number that never changes, so it is not state.
 */
export interface AgentTabPort {
  /** The window's current Profile: what a tab without an explicit profile is opened in. */
  profile(): string
  /** The one way to make a tab. `CreateTabOptions`: never a page-opened contents. */
  open(options: CreateTabOptions, profileId: string): TabInfo
  /** The record as the renderer sees it - the answer every agent tab call returns. */
  describe(id: number): TabInfo
  /** Tell the tab strip something changed. */
  announce(): void
  /** Move an existing tab; null when it closed under us. */
  navigate(id: number, url: string): TabInfo | null
  /** Close a tab. The caller has already checked that it is an agent tab. */
  close(id: number): void
  tabs(): AgentTabList
  /** The request log, when this window keeps one. `enabled()` decides whether the about:blank hop is worth it. */
  network(): { enabled(): boolean; warm(id: number, contents: WebContents): Promise<void> }
  /** A tab opened in this process makes its caller live immediately (see `liveOwners`). */
  markCallerLive(owner: string): void
  /** Private windows may never open agent tabs; the manager decides, this module asks. */
  isPrivate(): boolean
}

/**
 * Opening, moving and closing the tabs an agent owns.
 *
 * These three were the tail of the page tools (#169). They carry a policy - an owner's quota, the
 * global ceiling, a refusal in a private window - and nothing else, which is why they are their own
 * module rather than a fourth member of `PageTools`: the page tools have no idea who owns a tab.
 */
export class AgentTabs {
  constructor(
    private readonly port: AgentTabPort,
    /** Per-owner ceiling. A constructor argument: it never changes after the window is built. */
    private readonly perOwnerLimit: number
  ) {}

  async open(url: string, group = 'Agent work', profileId?: string, owner = ownerForAgent(process.pid)): Promise<TabInfo> {
    // Unreachable through today's router, kept as an invariant: a private manager must never be asked to
    // open an agent tab, because no router lookup walks private windows and the tab could not be closed.
    const refusal = openTabRefusal({ privateMode: this.port.isPrivate() })
    if (refusal !== null) throw new Error(refusal)
    const decision = decideOpenAgentTab(
      owner,
      this.port.tabs().all(),
      this.perOwnerLimit,
      TOTAL_AGENT_TAB_LIMIT
    )
    if (decision === 'owner-limit') {
      throw new Error(
        `${this.perOwnerLimit} tabs are already open for this task. Reuse one with navigate_tab, or close finished tabs before opening another.`
      )
    }
    if (decision === 'total-limit') {
      throw new Error(
        `${TOTAL_AGENT_TAB_LIMIT} agent tabs are already open across Aster. Close tabs you no longer need before opening more.`
      )
    }
    // A fresh webContents loses its first page's parse-time XHRs (measured 1 of 3), while an about:blank
    // hop first captures them 3 of 3. Only agent tabs pay for that: the page the agent asked for is the
    // one whose first requests the tool exists to see, and an agent tab has no history worth keeping.
    const warm = this.port.network().enabled() && /^https?:/i.test(url)
    const first = warm ? 'about:blank' : url
    const profile = profileId ?? this.port.profile()
    const created = this.port.open({ url: first, active: false, agent: true, group, owner }, profile)
    // A tab opened in this process makes its caller live immediately; hand-back must not wait for
    // the next chat-list reconciliation to learn about a brand-new conversation.
    this.port.markCallerLive(owner)
    const view = this.port.tabs().byId(created.id)
    if (!warm || view === undefined) return created
    const contents = view.webContents
    // A capture that cannot be started must not cost the caller its tab: `warm` never throws and is
    // bounded (3 s), the page opens either way, and `list_requests` reports `available: false` with the
    // reason when it is asked.
    await this.port.network().warm(created.id, contents)
    // Wait for the navigation to commit, not for the page to finish: the tool's answer is "the tab is
    // there", and a page with one hanging subresource must not hold open_tab. Five seconds is the
    // ceiling for even that; after it the tab is open and still loading, which is the truth.
    const committed = new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        contents.removeListener('did-navigate', done)
        resolve()
      }
      contents.once('did-navigate', done)
      timer = setTimeout(done, 5_000)
    })
    void contents.loadURL(url).catch((error: unknown) => {
      if (!contents.isDestroyed() && !String(error).includes('ERR_ABORTED')) {
        view.markLoadFailed()
        this.port.announce()
      }
    })
    await committed
    // The hop is not part of this tab's story: without this, Back would lead to a blank page.
    try {
      const history = contents.navigationHistory
      if (history.length() > 1 && history.canGoBack()) history.removeEntryAtIndex(0)
    } catch {
      // An older Electron without the navigationHistory API keeps the extra entry; the page still works.
    }
    return this.port.describe(view.id)
  }

  async navigate(id: number, url: string): Promise<TabInfo> {
    const view = this.port.tabs().byId(id)
    if (!view?.agent) throw new Error('navigate_tab can only move an Aster agent tab.')
    return this.port.navigate(id, url) ?? (() => { throw new Error('The requested agent tab has closed.') })()
  }

  async close(id: number): Promise<{ closed: boolean }> {
    const view = this.port.tabs().byId(id)
    if (view === undefined) return { closed: false }
    if (!view.agent) throw new Error('The agent may close only tabs that it opened.')
    this.port.close(id)
    return { closed: true }
  }
}
