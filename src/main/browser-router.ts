/**
 * The browser as the agent, remote access and the activity recorder see it: regular windows only.
 *
 * Their tools address a tab by id with no window in the call, so this router owns the two facts the
 * per-window `BrowserManager` cannot: which window holds an id, and which window is "the one you were
 * using". Both answers come from the registry's kind and focus order, which is why a private or Little
 * window is not filtered out here - it was never there.
 *
 * `listTabs()` flattens regular windows. `readTab(undefined)` means the active tab of the most recent
 * regular window, and `openAgentTab` lands there too. Tab ids are process-wide, so the lookup is a
 * map the router builds from the registry on each call rather than a second id table that could drift.
 */

import type { WebContents } from 'electron'
import type {
  ConfirmActionRequest,
  ConfirmActionResult,
  TabInfo
} from '../shared/types'
import type { MediaItem, MediaQuality } from '../shared/media'
import type { AgentEvent } from '../shared/agent-presence'
import type {
  BrowserManager,
  PresenceResult,
  TabReadResult,
  TracedTab
} from './browser-manager'
import type { TabScreenshotResult } from './page-tools'
import type { NetworkListQuery, NetworkListResult, NetworkLog, NetworkReadResult, NetworkStartResult } from './network-log'
import type { WindowRegistry } from './window-registry'
import { ownerForAgent } from './tab-owner'
import type { ExternalGrant } from './tab-ownership'

/** What the router needs from a window entry. `index.ts` stores the whole context under this shape. */
export interface BrowserWindowValue {
  readonly browser: BrowserManager
}

/** The media work the agent may ask for. Implemented by main's MediaManager, not by a window. */
export interface BrowserMediaHost {
  list(tabId: number): MediaItem[]
  download(
    tabId: number | undefined,
    input: { itemId?: string; url?: string; quality?: MediaQuality }
  ): Promise<{ filename?: string; message: string }>
  run(
    tabId: number | undefined,
    program: 'yt-dlp' | 'ffmpeg' | 'ffprobe',
    args: string[]
  ): Promise<{ code: number | null; stdout: string; stderr: string; command: string }>
}

export interface AgentBrowser {
  currentProfileId(): string
  activeTab(): TabInfo | null
  listTabs(): TabInfo[]
  /** True when the id exists, but only in a private window. A refusal fact, not a grant. */
  privateTab(id: number): boolean
  accessibleToAgent(id: number): boolean
  accessibleToCaller(caller: string, id: number, grant?: ExternalGrant): boolean
  /** Whether the tab was opened by an agent (not merely looked at by one). */
  agentDriven?(id: number): boolean
  /** The agent tab a webContents belongs to, with its Profile, or null for any other page. */
  agentTabOfContents?(contentsId: number): { id: number; profileId: string | null } | null
  /**
   * Whether this caller owns the tab, as opposed to being allowed to look at it.
   *
   * Declared here because the guard's write rule asks for it: without the declaration the interface
   * says the object cannot answer, so a write row would have to treat every tab as not owned. The
   * implementation has existed on the router since the owner rule landed - this only stops the type
   * from hiding it.
   */
  ownsTab(caller: string, id: number): boolean
  /**
   * The tab's `webContents`, for the tools that must run inside the page (isolated-world scripts,
   * dialog events). Declared here for the same reason `ownsTab` is: the implementation has existed
   * since before this interface did, and a member the type does not admit is a member whose
   * deletion nothing notices.
   */
  webContentsOf(id: number): WebContents | null
  readTab(id?: number, maxChars?: number): Promise<TabReadResult>
  screenshotTab(id?: number): Promise<TabScreenshotResult>
  openAgentTab(url: string, group?: string, profileId?: string, owner?: string): Promise<TabInfo>
  navigateAgentTab(id: number, url: string): Promise<TabInfo>
  closeAgentTab(id: number): Promise<{ closed: boolean }>
  confirmAction(request: ConfirmActionRequest): Promise<ConfirmActionResult>
  mediaList(tabId?: number): MediaItem[]
  mediaDownload(
    tabId: number | undefined,
    input: { itemId?: string; url?: string; quality?: MediaQuality }
  ): Promise<{ filename?: string; message: string }>
  mediaRun(
    tabId: number | undefined,
    program: 'yt-dlp' | 'ffmpeg' | 'ffprobe',
    args: string[]
  ): Promise<{ code: number | null; stdout: string; stderr: string; command: string }>
  windowKindOf(tabId: number): 'regular' | 'private' | 'little' | null
  networkStart(tabId: number, pattern?: string): NetworkStartResult
  networkList(tabId: number, query: NetworkListQuery): NetworkListResult
  networkRead(
    tabId: number,
    requestId: string,
    part: 'request' | 'response',
    maxChars: number
  ): Promise<NetworkReadResult>
}

export class BrowserRouter implements AgentBrowser {
  private media: BrowserMediaHost | null = null

  /** main's MediaManager; set once at startup, before any agent turn. */
  setMediaHost(host: BrowserMediaHost): void {
    this.media = host
  }

  private network: NetworkLog | null = null

  /** main's one NetworkLog; set once at startup, before any agent turn. */
  setNetworkLog(log: NetworkLog): void {
    this.network = log
  }

  /**
   * The contents a network tool reads, or a refusal naming why there is none.
   *
   * The wording is the tool's error, not a fallback list: "no requests" and "could not look" must not be
   * the same answer, so a tab that is not in a regular window fails here instead of returning [].
   */
  private networkTarget(tabId: number): Electron.WebContents {
    const contents = this.find(tabId)?.webContentsOf(tabId) ?? null
    if (contents === null) throw new Error('无法附加网络采集：找不到这个标签（可能已关闭）。')
    return contents
  }

  networkStart(tabId: number, pattern?: string): NetworkStartResult {
    return this.requireNetwork().start(tabId, this.networkTarget(tabId), pattern)
  }

  networkList(tabId: number, query: NetworkListQuery): NetworkListResult {
    return this.requireNetwork().list(tabId, this.networkTarget(tabId), query)
  }

  networkRead(
    tabId: number,
    requestId: string,
    part: 'request' | 'response',
    maxChars: number
  ): Promise<NetworkReadResult> {
    return this.requireNetwork().read(tabId, this.networkTarget(tabId), requestId, part, maxChars)
  }

  private requireNetwork(): NetworkLog {
    if (this.network === null) throw new Error('无法附加网络采集：网络采集层没有启动。')
    return this.network
  }

  constructor(
    private readonly windows: WindowRegistry<BrowserWindowValue>,
    /** Makes a regular window when the agent asks for a tab and none exists. */
    private readonly ensureRegular: () => BrowserManager | null = () => null
  ) {}

  private regular(): BrowserManager[] {
    return this.windows.regular().map((entry) => entry.value.browser)
  }

  private front(): BrowserManager | null {
    return this.windows.mostRecentRegular()?.value.browser ?? null
  }

  private find(tabId: number): BrowserManager | null {
    for (const browser of this.regular()) {
      if (browser.listTabs().some((tab) => tab.id === tabId)) return browser
    }
    return null
  }

  currentProfileId(): string {
    return this.front()?.currentProfileId() ?? ''
  }

  listTabs(): TabInfo[] {
    return this.regular().flatMap((browser) => browser.listTabs())
  }

  /**
   * Whether an id belongs to a private window - a fact only, never a way in.
   *
   * A prompt that names a private window's tab is answered with "There is no tab N.": true about this
   * router, false about the browser, and it reads as "your browser broke" to anyone looking at that
   * page. The tool guard asks this to say why instead.
   *
   * Today the product never sends such an id - the agent panel is not mounted in a private window
   * (`App.tsx:125`, `:282`), so this is a boundary, not a live path. It exists because `activeTabId` is
   * a number the renderer chose and main does not take that on trust: an injected script, an extension,
   * or a future panel is enough for the id to be real.
   *
   * Enumeration stays regular-only. Widening `listTabs()` or `find()` to answer this would expose the
   * page and change six boolean probes into throws; this method answers one question and nothing else.
   * Little windows are deliberately not included: their ids keep the old wording, which is another card.
   */
  /**
   * Which kind of window holds a tab id.
   *
   * A provenance fact for tool results, never a way in: the tools still only ever reach tabs through
   * `find()`, which walks regular windows. This exists so a result can say "that tab is in the regular
   * window" instead of leaving the caller to assume it, because `byArg, required:false` tools fall back
   * to the most recent regular window's active tab when no id is given - and "fell back to another
   * window" must be visible rather than silent.
   */
  windowKindOf(tabId: number): 'regular' | 'private' | 'little' | null {
    for (const entry of this.windows.all()) {
      if (entry.value.browser.listTabs().some((tab) => tab.id === tabId)) return entry.kind
    }
    return null
  }

  privateTab(tabId: number): boolean {
    return this.windows
      .ofKind('private')
      .some((entry) => entry.value.browser.listTabs().some((tab) => tab.id === tabId))
  }

  activeTab(): TabInfo | null {
    return this.front()?.activeTab() ?? null
  }

  frontTabId(): number | null {
    return this.front()?.frontTabId() ?? null
  }

  accessibleToAgent(id: number): boolean {
    return this.find(id)?.accessibleToAgent(id) ?? false
  }

  accessibleToCaller(caller: string, id: number, grant?: ExternalGrant): boolean {
    const browser = this.find(id)
    if (browser === null) return false
    return browser.accessibleToCaller(caller, id, grant, grant === undefined ? undefined : this.foregroundActiveId(grant.profile))
  }

  /**
   * The Aster window-level foreground active tab for a Profile; never OS focus.
   *
   * A different Profile in front returns null on purpose: this is the "user is pointing at this
   * page" permission, not a search for any window that happens to show the Profile. Do not turn it
   * into a scan across background windows; that would silently widen the grant.
   */
  foregroundActiveId(profileId: string): number | null {
    const browser = this.front()
    if (browser === null || browser.currentProfileId() !== profileId) return null
    return browser.activeTab()?.id ?? null
  }

  ownsTab(caller: string, id: number): boolean {
    return this.find(id)?.ownsTab(caller, id) ?? false
  }

  releaseOwner(caller: string): void {
    for (const browser of this.regular()) browser.releaseOwner(caller)
  }

  traceTab(id: number): TracedTab | null {
    return this.find(id)?.traceTab(id) ?? null
  }

  agentDriven(id: number): boolean {
    return this.find(id)?.agentDriven(id) ?? false
  }

  agentTabOfContents(contentsId: number): { id: number; profileId: string | null } | null {
    for (const browser of this.regular()) {
      const id = browser.tabIdOfWebContents(contentsId)
      if (id === null || !browser.agentDriven(id)) continue
      const tab = browser.listTabs().find((entry) => entry.id === id)
      return tab === undefined ? null : { id, profileId: tab.profileId ?? null }
    }
    return null
  }

  webContentsOf(id: number): WebContents | null {
    return this.find(id)?.webContentsOf(id) ?? null
  }

  suspendIdleTabs(now?: number): number[] {
    return this.regular().flatMap((browser) => browser.suspendIdleTabs(now))
  }

  async refreshInputHolding(): Promise<void> {
    await Promise.all(this.regular().map((browser) => browser.refreshInputHolding()))
  }

  detachProfile(profileId: string): { urls: string[]; activeIndex: number } {
    // One profile is open in one window at a time in this build; a window that has no tab from it is
    // not the one whose tabs need saving.
    for (const browser of this.regular()) {
      const detached = browser.detachProfile(profileId)
      if (detached.urls.length > 0) return detached
    }
    return { urls: [], activeIndex: 0 }
  }

  async readTab(id?: number, maxChars?: number): Promise<TabReadResult> {
    const browser = id === undefined ? this.front() : this.find(id)
    if (browser === null) throw new Error(id === undefined ? 'There is no tab.' : `There is no tab ${id}.`)
    return browser.readTab(id, maxChars)
  }

  async screenshotTab(id?: number): Promise<TabScreenshotResult> {
    const browser = id === undefined ? this.front() : this.find(id)
    if (browser === null) throw new Error(id === undefined ? 'There is no tab.' : `There is no tab ${id}.`)
    return browser.pages.screenshotTab(id)
  }

  async openAgentTab(url: string, group = 'Agent work', profileId?: string, owner = ownerForAgent(process.pid)): Promise<TabInfo> {
    const browser = this.front() ?? this.ensureRegular()
    if (browser === null) throw new Error('No regular window is open to hold the tab.')
    return browser.agentTabs.open(url, group, profileId, owner)
  }

  async navigateAgentTab(id: number, url: string): Promise<TabInfo> {
    const browser = this.find(id)
    if (browser === null) throw new Error(`There is no tab ${id}.`)
    return browser.agentTabs.navigate(id, url)
  }

  async closeAgentTab(id: number): Promise<{ closed: boolean }> {
    const browser = this.find(id)
    if (browser === null) return { closed: false }
    return browser.agentTabs.close(id)
  }

  async confirmAction(request: ConfirmActionRequest): Promise<ConfirmActionResult> {
    const browser = request.tabId === undefined ? this.front() : this.find(request.tabId)
    if (browser === null) {
      throw new Error(
        request.tabId === undefined ? 'There is no tab to confirm on.' : `There is no tab ${request.tabId}.`
      )
    }
    return browser.confirmAction(request)
  }

  mediaList(tabId?: number): MediaItem[] {
    const id = tabId ?? this.frontTabId()
    return id === null ? [] : (this.media?.list(id) ?? [])
  }

  async mediaDownload(
    tabId: number | undefined,
    input: { itemId?: string; url?: string; quality?: MediaQuality }
  ): Promise<{ filename?: string; message: string }> {
    if (!this.media) throw new Error('Media downloads are not available.')
    const id = tabId ?? this.frontTabId() ?? undefined
    const tab = id === undefined ? this.activeTab() : this.listTabs().find((entry) => entry.id === id)
    const url = input.url ?? tab?.url ?? ''
    return this.media.download(id, { ...input, ...(url !== '' ? { url } : {}) })
  }

  async mediaRun(
    tabId: number | undefined,
    program: 'yt-dlp' | 'ffmpeg' | 'ffprobe',
    args: string[]
  ): Promise<{ code: number | null; stdout: string; stderr: string; command: string }> {
    if (!this.media) throw new Error('Media tools are not available.')
    return this.media.run(tabId ?? this.frontTabId() ?? undefined, program, args)
  }

  /** Close a run's tabs wherever their windows are; one answer for the whole offer. */
  closeRunTabs(tabIds: readonly number[]): { closed: number; restorable: Array<{ url: string; title: string }> } {
    const closed: Array<{ url: string; title: string }> = []
    let count = 0
    for (const id of tabIds) {
      const browser = this.find(id)
      if (browser === null) continue
      const result = browser.closeRunTabs([id])
      count += result.closed
      closed.push(...result.restorable)
    }
    return { closed: count, restorable: closed }
  }

  /** Presence is per tab and the manager owns it; the router only finds the right one. */
  applyPresence(tabId: number, event: AgentEvent): PresenceResult {
    const browser = this.find(tabId)
    return browser === null ? { ok: false, reason: 'unknown-tab' } : browser.applyPresence(tabId, event)
  }

  /**
   * Tell every window the round is over, once, when the person stops it.
   *
   * The router is the only place that can see all windows, and a stopped round can have left a tool call in
   * flight in any of them. Returns how many tabs actually moved, so the caller can say a number instead of
   * claiming success.
   */
  settlePresenceAfterStop(): number {
    let settled = 0
    for (const browser of this.regular()) settled += browser.settlePresenceAfterStop()
    return settled
  }
}

