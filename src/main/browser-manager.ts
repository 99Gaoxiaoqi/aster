import { randomUUID } from 'node:crypto'
import { BrowserWindow, Menu, Notification, WebContentsView, clipboard, session, shell } from 'electron'
import type { WebContents, WebFrameMain } from 'electron'
import type { NetworkLog } from './network-log'
import type {
  TabInfo,
  TabGroupInfo,
  Rect,
  CreateTabOptions,
  ConfirmActionRequest,
  ConfirmActionResult,
  BehaviourSettings,
  PermissionCard
} from '../shared/types'
import { HIGH_RISK_ACTIONS, REMEMBERABLE_ACTIONS } from '../shared/types'
import { approvals } from './interaction/approval'
import { normalizeDropTarget, planTabDrop, type DropTarget } from '../shared/tab-drag'
import { shellPageOf, shellPageUrl, type ShellPage } from '../shared/pages'
import { DEFAULT_PROFILE_ID } from '../shared/profiles'
import {
  DEFAULT_GROUP_COLOR,
  copyGroups,
  isGroupColor,
  normalizeGroupName,
  recolorGroup as withGroupColor,
  removeGroup as withoutGroup,
  renameGroup as withGroupName,
  sanitizeGroups,
  setGroupCollapsed as withGroupCollapsed
} from '../shared/user-groups'
import type { SessionSnapshot, SessionTab } from '../shared/tab-session'
import { stepZoom } from './zoom'
import { splitRects } from './split-layout'
import { LINK_MODE_CHANNEL, QUICK_LOOK_CONTROLS_URL, behindRect } from '../shared/quick-look'
import { QuickLookView } from './quick-look-view'
import { LinkStatusView } from './link-status-view'
import { SWEEP_POLICY, pickForSweep, type TabSignals } from './tab-lifecycle'
import { EXTRACT_SCRIPT, readable, type ReaderResult } from './reader'
import { join } from 'node:path'
import { identitySource, presentsAsChrome } from './browser-identity'
import { RECORD_WORLD } from '../shared/record-protocol'
import { recordInstallScript } from './record-script'
import { selectionBarInstallScript, selectionBarWriteScript } from './selection-bar-script'
import { SelectionCardView, selectionCardUrl } from './selection-card-view'
import { placeSelectionCard } from '../shared/selection-card'
import type { SelectionRect } from '../shared/selection-protocol'
import type { SelectionWriteMode } from '../shared/selection-write'
import { AgentOverlayView } from './agent-overlay-view'
import { AgentPageView } from './agent-page-view'
import { watchAgentPointer } from './agent-pointer'
import { agentOverlayLabels } from './agent-overlay-copy'
import {
  dockStateFor,
  edgeToneFor,
  type AgentEdgeTone,
  type AgentDockState,
  type AgentRunView
} from '../shared/agent-visuals'
import { next, presenceOf, shouldSettleAfterStop, SETTLE_EVENT_ON_STOP, type AgentEvent, type AgentState, type Presence } from '../shared/agent-presence'
import { glideMs, pointerOnCursor, type CursorPoint } from '../shared/agent-cursor'
import { DEFAULT_WAKE_LIMITS, planWake, type WakeTab } from './tab-wake-budget'
import { planClear } from './clear-tabs'
import { INPUT_PROBE } from './input-probe'
import {
  HANG_GRACE_MS,
  applyHangEvent,
  chooseStop,
  chooseWait,
  dialogDue,
  hangDialog,
  initialHangState,
  type HangState
} from './page-hang'
import { SEARCH_PROBE_SCRIPT } from './site-search-probe'
import { wakeTabView } from './wake-tab-view'
import { isTranslatablePage, selectionProblem, type TranslateInto } from './translate'
import {
  batchBlocks,
  buildBlockSource,
  detectDocumentLanguage,
  languageIsTarget,
  normalizeSiteList,
  siteMatches,
  siteOfUrl,
  writebackPlan,
  type BlockItem,
  type RawBlock
} from './page-translate-model'
import { chooseConfirmTab, placeConfirmCard } from './confirm-tab'
import {
  applyWritebackScript,
  collectScript,
  hideOverlayScript,
  overlayScript,
  pageTranslateLabels,
  restoreScript,
  type FrameWriteback
} from './page-translate-script'
import { tidyTitle } from './tidy'
import { compileRoutes, resolveRoute } from './link-routes'
import { hasRecentInput, planWindowOpen } from './window-open'
import type { PermissionStore } from './permission-store'
import { attachContextMenu, type MenuRuntime } from './context-menu'
import { scrubUrl, type ActivityInput } from './activity-log'
import { accessFor, decideOpenAgentTab, openTabRefusal, USER_TAB_OWNER, type ExternalGrant } from './tab-ownership'
import { reconcileTabOwner, releaseTabOwner, type ReconciledOwner } from './tab-reconcile'
import { ownerForAgent } from './tab-owner'
import { createSources, type WindowSources } from './sources'

interface TabRecord {
  id: number
  view: WebContentsView
  title: string
  url: string
  displayUrl: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  agent: boolean
  /** Whether the agent opened this tab. Survives a take-over; `agent` is the current owner. */
  agentOwned: boolean
  /** The session that currently owns this tab; user-created and legacy tabs are 'user'. */
  owner: string
  /** The session that opened it; survives a user take-over. */
  openedBy?: string
  group: string
  color: string
  crashed: boolean
  muted: boolean
  private: boolean
  /** The profile whose session this tab browses in; null for a private tab, which has no profile. */
  profileId: string | null
  /** Fixed to the sidebar's tile strip. Independent of ownership: it changes where a tab is drawn. */
  pinned: boolean
  /** A user group id, or '' for ungrouped. Separate from `group`, which is the agent's own label. */
  groupId: string
  /**
   * The shell page this tab shows, or null for an ordinary document.
   *
   * Not a document at all: the view exists (a tab has one) but is never put in front, and the renderer
   * draws the page in the content rectangle instead. `url` still names it, so the address bar, the
   * session file and the closed-tab stack treat it as a tab like any other.
   */
  shellPage: ShellPage | null
  /** Set when the tab was unloaded for being idle; the url to come back to. */
  suspendedUrl: string | null
  /** Last time this tab was the active one, used by the idle sweep. */
  lastActiveAt: number
}

/** What `createTab` accepts in main: the IPC options plus a page's own contents to adopt. */
interface CreateTabInput extends CreateTabOptions {
  /** A webContents created by the page (window.open); the tab is built around it, not a new one. */
  webContents?: WebContents
}

/**
 * The contents Electron made for a page-opened window.
 *
 * Electron's docs say a `createWindow` response "should use passed `options`", and at runtime those
 * options carry the `webContents` already created for the child - a field the constructor type does
 * not declare. The shape is checked rather than believed: a version that stops passing it gets a
 * normally-loaded tab instead of an adopted object that is not a webContents.
 */
const openedWebContents = (options: Electron.BrowserWindowConstructorOptions): WebContents | undefined => {
  if (!('webContents' in options)) return undefined
  const candidate: unknown = options.webContents
  if (typeof candidate !== 'object' || candidate === null) return undefined
  if (!('isDestroyed' in candidate) || !('loadURL' in candidate) || !('getURL' in candidate)) return undefined
  return candidate as WebContents
}

  /**
   * The shape of `session.json`, used for saving and restoring. `agent` is optional because the
   * current save policy keeps only user tabs; restore already honours it so persisting agent tabs
   * later is a one-line change, not a new type.
   */
export type RestorableTab = SessionTab

/** One event the activity recorder needs, in the manager's own terms. */
export type ActivityTraceEvent =
  | { kind: 'opened'; tabId: number; url: string; title: string; private: boolean; agent: boolean }
  | { kind: 'title'; tabId: number; title: string }
  | { kind: 'dom-ready'; tabId: number }
  | { kind: 'navigate'; tabId: number; url: string; isSameDocument: boolean; index: number; length: number }
  | { kind: 'closed'; tabId: number }

/** The answer to the unresponsive dialog. Refusals are values so a click that does nothing can say why. */
export type HangActionResult =
  | { stopped: true; tabId: number }
  | { stopped: false; reason: 'waiting' | 'not-hanging' | 'already-recovered' }

/** What `readTab` hands an agent or a remote session: the page, already reduced to text. */
export interface TabReadResult {
  tabId: number
  title: string
  url: string
  text: string
  truncated: boolean
}

/** What `screenshotTab` hands back, including the capture's own pixel size. */
export interface TabScreenshotResult {
  tabId: number
  title: string
  url: string
  dataUrl: string
  width: number
  height: number
}

/** The state machine's answer when presence is applied to a tab. */
export interface PresenceResult {
  ok: boolean
  reason?: string
}

/** The little a navigation trace needs, named so the router can forward it without repeating the shape. */
export interface TracedTab {
  id: number
  url: string
  title: string
  private: boolean
  agent: boolean
}

/** Our own world for the selection bar, so the page cannot see or rewrite it. */
const SELECTION_WORLD = 1901

/** The panels' corner radius, the same number as the stylesheet's --panel-radius. */
const PANEL_RADIUS = 12
const USER_TAB_COLOR = '#7f95d1' // colour-literal:ok #7f95d1 a 6px tab dot, not a surface: it has to out-saturate the pale backboard to stay visible
const AGENT_TAB_COLOR = '#4fd1a5' // colour-literal:ok #4fd1a5 same dot, its own hue so the owner is readable at a glance

/**
 * `Menu` itself does not satisfy `MenuRuntime`: Electron wants a mutable array, the menu builder
 * hands it a readonly one. One adapter keeps that mismatch here instead of widening the contract.
 */
const menuRuntime: MenuRuntime = {
  // `TemplateItem` mirrors the constructor options this app uses; the cast is here, once, instead
  // of widening `MenuRuntime` and pushing Electron's mutable-array signature into every caller.
  buildFromTemplate: (template) =>
    Menu.buildFromTemplate([...template] as unknown as Electron.MenuItemConstructorOptions[])
}
const NEW_TAB_URL = 'aster://newtab'
/**
 * `aster://newtab` comes back from Chromium as `aster://newtab/`, so compare by shape, not equality.
 * Query and fragment are allowed on purpose: treating an unrecognised new-tab page as a real page
 * costs a stray session entry and a raw URL in the address bar, while the opposite mistake only
 * clears a field the user retypes. The two errors are not equally expensive, so this leans wide.
 */
const NEW_TAB_PATTERN = /^aster:\/\/newtab(?:\/|[?#]|$)/
const isNewTabUrl = (url: string): boolean => NEW_TAB_PATTERN.test(url)
const TOTAL_AGENT_TAB_LIMIT = 24

/**
 * Does this page hold something the user typed and did not send?
 *
 * The rule is Chrome's Memory Saver rule, in its own words: a field that is not empty, and whose value
 * is not what it started with. Toast text, placeholder values and a field the page reset all have to
 * read as "nothing of mine here", or a tab is kept alive by markup nobody typed into.
 */

/**
 * One counter for the whole process, not one per manager.
 *
 * Agent tools, the activity database and remote access address a tab by id with no window in the
 * call, so a second regular window starting again at 1 would make two different pages answer to the
 * same name. Per-window state (groups, the active tab) still lives on the manager.
 */
let tabIdCounter = 0
const nextTabId = (): number => {
  tabIdCounter += 1
  return tabIdCounter
}

/** A single block larger than this is a document, not a paragraph; it stays in the original. */
const MAX_BLOCK_CHARS = 12_000

/**
 * What in-page translation needs from the owner: the configured model, the two site rules, and the
 * words of the interface. Injected the same way as the other sinks so the manager stays testable and
 * the key never enters this file.
 */
export interface PageTranslateHost {
  readonly ready: () => boolean
  readonly target: () => TranslateInto
  readonly translate: (texts: readonly string[], into: TranslateInto) => Promise<readonly (string | null)[]>
  readonly sites: () => { auto: string[]; never: string[] }
  readonly setSites: (patch: { auto?: readonly string[]; never?: readonly string[] }) => {
    auto: string[]
    never: string[]
  }
  readonly language: () => 'zh-CN' | 'en'
}

interface CollectedPage {
  readonly lang: string
  readonly sample: string
  readonly blocks: RawBlock[]
}

const numberPath = (value: unknown): number[] | null =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'number' && Number.isInteger(entry) && entry >= 0)
    ? (value as number[])
    : null

const blockItem = (raw: unknown): BlockItem | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const item = raw as Record<string, unknown>
  const path = numberPath(item.p)
  if (path === null) return null
  if (item.k === 't' && typeof item.v === 'string') return { kind: 'text', path, text: item.v }
  if ((item.k === 'o' || item.k === 'c' || item.k === 'a') && typeof item.tag === 'string') {
    return item.k === 'o'
      ? { kind: 'open', path, tag: item.tag }
      : item.k === 'c'
        ? { kind: 'close', path, tag: item.tag }
        : { kind: 'atom', path, tag: item.tag }
  }
  return null
}

/** What the injected collector returned, checked rather than trusted: a page can redefine anything. */
const collectedPage = (raw: unknown): CollectedPage | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.blocks)) return null
  const blocks: RawBlock[] = []
  for (const candidate of record.blocks) {
    if (typeof candidate !== 'object' || candidate === null) continue
    const block = candidate as Record<string, unknown>
    const root = numberPath(block.root)
    if (root === null || !Array.isArray(block.items)) continue
    const items = block.items.map(blockItem).filter((item): item is BlockItem => item !== null)
    if (items.length > 0) blocks.push({ root, items })
  }
  return {
    lang: typeof record.lang === 'string' ? record.lang : '',
    sample: typeof record.sample === 'string' ? record.sample : '',
    blocks
  }
}

/**
 * The token for an approved card, or nothing when there is no tab to bind it to.
 *
 * A url-only card (open this address) names no tab, and the remembered path answers without a card;
 * both return an empty object so the caller keeps the result it already had. The token is bound to the
 * tab that was on the card, which is why `record?.id` is passed rather than anything the model sent.
 */
const approvalFor = (tabId: number | undefined, request: ConfirmActionRequest): { approval?: ReturnType<typeof approvals.issue> } =>
  tabId === undefined ? {} : { approval: approvals.issue({ tabId, kind: request.action, summary: request.summary }) }

export class BrowserManager {
  /** This window's three sources. Per instance, not per process: two windows must not share a binder. */
  private readonly sources: WindowSources = createSources()
  private readonly tabs = new Map<number, TabRecord>()
  /** True while a caller is replacing the window's tabs; closing the last one must not make a new tab. */
  private replacingTabs = false
  private readonly permissions = new Map<string, (result: ConfirmActionResult) => void>()
  private readonly activeCards = new Map<string, PermissionCard>()
  private readonly permissionTimers = new Map<string, NodeJS.Timeout>()
  /**
   * Window defaults set by the owner at construction. A private window's every tab is private, may not
   * reach extensions, and has no session file; a Little Window has no session file either. Defaults keep
   * a manager built without an owner (the tests) behaving like a regular window.
   */
  defaultPrivate = false
  extensionVisible = true
  persistSession = true
  /** The in-memory session this window owns; private windows set this before the first tab. */
  /** This window's keyboard binder. A single module-level one would attach another window's keys. */
  /**
   * Where a page's `window.open` goes. The owner answers by window kind; `tab` lets this manager adopt
   * the page, `little`/`same` are performed by `windowOpenAct` after the popup guard has run.
   */
  windowOpenSink: ((url: string, disposition: string, features: string) => 'tab' | 'little' | 'same' | 'deny') | null = null
  /** The owner's side of a click that needs a window rather than a tab. */
  windowOpenAct: ((kind: 'little' | 'same', url: string) => void) | null = null
  private saver: ((state: SessionSnapshot) => void) | null = null
  private nextGroupId = 1
  /**
   * When each page last received a real click or keypress. `WeakMap` so a closed tab's entry goes
   * with its webContents instead of waiting for a sweep. Read by the popup guard in `window-open.ts`.
   */
  private readonly lastInputAt = new WeakMap<WebContents, number>()
  /** User-defined groups, in creation order. The tabs refer to these by id. */
  private readonly groups: TabGroupInfo[] = []
  private activeId: number | null = null
  private contentBounds: Rect | null = null
  private pageHidden = false
  /** The tab shown beside the active one. Null means one pane. */
  private splitId: number | null = null
  /** The card over the page, and the tab it belongs to. One per window: switching tabs closes it. */
  private quickLook: QuickLookView | null = null
  private quickLookParentId: number | null = null
  /** The selection result card: a second overlay, independent of Quick Look and closed with its tab. */
  private selectionCard: SelectionCardView | null = null
  private selectionCardParentId: number | null = null
  private selectionCardAnchor: SelectionRect | null = null
  private zoomStore: { levelFor: (url: string) => number; setLevel: (url: string, factor: number) => number } | null = null
  /**
   * The behaviour settings, read through a function rather than held as a copy: a tidy rule or a
   * route can be changed while a tab is open, and a copy taken at startup would keep applying the
   * setting the user has just turned off.
   */
  /** Reader results, keyed by a number the page url carries. Bounded; see `openReader`. */
  private readonly readerResults = new Map<number, ReaderResult>()
  private readerKey = 0
  /** In-page translation: the model side, the site rules, and which run owns each tab. */
  private translateHost: PageTranslateHost | null = null
  private readonly translateRuns = new Map<number, number>()
  private readonly translateBusy = new Set<number>()
  /** Tabs whose page holds unsent form input, refreshed by a probe before each sweep. */
  private readonly inputHolding = new Set<number>()
  /** Where page content loads. Defaults to the default session, which is the layout every install starts in. */

  setWebSession(source: () => Electron.Session): void {
    this.sources.useWebSession(source)
  }

  /** The in-memory session a private window owns, chosen once before its first tab exists. */
  setPrivateSession(source: () => Electron.Session): void {
    this.sources.usePrivateSession(source)
  }

  /** This window's keyboard binder. Set instead of the module fallback so keys reach the right window. */
  setShortcutBinder(binder: { attach: (contents: Electron.WebContents) => void } | null): void {
    this.sources.useShortcutBinder(binder)
  }

  /** Where this window's session snapshot goes. A Little Window and a private window never call it. */
  setSessionSaver(saver: ((state: SessionSnapshot) => void) | null): void {
    this.saver = saver
  }

  private webSession(): Electron.Session {
    return this.sources.webSessionFrom()?.() ?? session.defaultSession
  }

  /**
   * Where a profile's tabs browse.
   *
   * Default's session is the one the layout plan chose (the default session, or `persist:aster-web` in
   * split layout), so an install that never made a profile behaves exactly as before. Another profile's
   * session is made by index.ts on first use and kept there, because Chromium does not have a way to hand
   * one back.
   */
  private profileSessionSource: ((profileId: string) => Electron.Session) | null = null

  setProfileSession(source: (profileId: string) => Electron.Session): void {
    this.profileSessionSource = source
  }

  private profileSession(profileId: string): Electron.Session {
    return this.profileSessionSource?.(profileId) ?? this.webSession()
  }

  /** Media sniffing hooks: a regular tab is watched, and its title follows for the downloads page. */
  private mediaWatchSink: ((tabId: number, webContents: WebContents, title: string) => void) | null = null
  private mediaTitleSink: ((tabId: number, title: string) => void) | null = null

  setMediaWatch(
    watch: (tabId: number, webContents: WebContents, title: string) => void,
    title: (tabId: number, title: string) => void
  ): void {
    this.mediaWatchSink = watch
    this.mediaTitleSink = title
  }

  /**
   * Where a regular tab's network evidence is collected.
   *
   * Set once at startup, like the media sink. Collection starts when the tab is created, not when a tool
   * asks: the requests that explain a blank page have already happened by then, so a lazy attach would
   * answer "nothing was sent" about a page that sent plenty.
   */
  private networkLog: NetworkLog | null = null

  setNetworkLog(log: NetworkLog): void {
    this.networkLog = log
  }

  /**
   * The profile the space on screen browses in.
   *
   * A tab is created in this profile, never in a profile a tab chose: a renderer-supplied id would let
   * one space's page open another profile's session, which is the boundary profiles exist to draw.
   */
  private currentProfileSource: (() => string) | null = null

  setCurrentProfile(source: () => string): void {
    this.currentProfileSource = source
  }

  currentProfileId(): string {
    const id = this.currentProfileSource?.()
    return typeof id === 'string' && id !== '' ? id : DEFAULT_PROFILE_ID
  }

  /** The per-profile permission store; index.ts owns the map, this only asks for the tab's entry. */
  private permissionStoreSource: ((profileId: string) => PermissionStore | undefined) | null = null

  setPermissionStoreSource(source: (profileId: string) => PermissionStore | undefined): void {
    this.permissionStoreSource = source
  }

  private permissionStoreFor(profileId: string | null): PermissionStore | undefined {
    return this.permissionStoreSource?.(profileId ?? DEFAULT_PROFILE_ID) ?? this.permissionStore
  }

  private behaviourSource: (() => BehaviourSettings) | null = null
  private saveTimer: NodeJS.Timeout | undefined
  private restored = false
  /**
   * The identities the last reconciliation saw; hand-back must not write a dead one.
   *
   * Per-manager is safe today because restored tabs are created only in the windows that own them at
   * startup, and runtime tabs add their owner in `openAgentTab()`. If a future window can inherit
   * restored tabs, this must become a process-level source rather than a copied set.
   */
  private liveOwners: ReadonlySet<string> = new Set()
  /** The link-address pill over the page's foot; created with the window, empty until a link is hovered. */
  private readonly linkStatus: LinkStatusView
  /**
   * The agent's one native layer: the dock. Edge glow and the pointer are injected stylesheets in the
   * page, because a view over the whole page cannot pass a click through and the memory budget allows
   * this window exactly one more `WebContentsView`.
   */
  private agentOverlay: AgentOverlayView | null = null
  /** The language every surface this manager draws should use: the agent overlay and the native menus. */
  private uiLanguage: (() => 'zh-CN' | 'en') | null = null
  /** Where the current run's step comes from; index.ts owns the run, this only asks. */
  private agentRunSource: (() => AgentRunView) | null = null
  /** Stop the run from the dock. One agent process for the whole app, so one sink. */
  agentStopSource: (() => void) | null = null
  /** Per-tab stylesheets: the edge and the pointer. One entry per live tab, dropped with the tab. */
  private readonly pageViews = new Map<number, AgentPageView>()
  private edgeTabId: number | null = null
  /** Where the agent last pointed in each tab, in that page's CSS pixels. */
  private readonly cursorPoints = new Map<number, CursorPoint>()
  private cursorTabId: number | null = null
  private cursorDismissed = false
  private lastAgentPointAt = 0

  setUiLanguage(source: () => 'zh-CN' | 'en'): void {
    this.uiLanguage = source
  }

  /** index.ts owns the run; the manager owns where it shows. */
  setAgentRunSource(source: () => AgentRunView): void {
    this.agentRunSource = source
  }

  /** The run's visible step changed: repaint this window's dock and edge. */
  agentRunChanged(): void {
    this.refreshAgentOverlay()
  }

  constructor(
    private readonly win: BrowserWindow,
    private readonly emit: (event: {
      type: 'tabs'
      tabs: TabInfo[]
      activeId: number | null
      groups?: TabGroupInfo[]
    }) => void,
    private readonly agentTabLimit = 20,
    private readonly onVisit?: (visit: {
      title: string
      url: string
      owner: 'user' | 'agent'
      profileId: string
    }) => void,
    private readonly permissionStore?: PermissionStore,
    private readonly onPermission?: (card: PermissionCard | null) => void,
    /**
     * Where activity goes. Optional and injected so this file stays testable without a log on disk, and
     * so the four event sites below can be read as a list rather than searched for in a store.
     */
    private readonly onActivity?: (input: ActivityInput) => void,
    /** Which urls are pinned. Last in the list so the positional callers written before it still line up. */
    private readonly pinnedUrls?: () => readonly string[]
  ) {
    this.linkStatus = new LinkStatusView(
      win,
      (contents) => this.boundsOfPage(contents),
      () => this.activePageContents()?.focus()
    )
    win.on('minimize', () => this.refreshAgentOverlay())
    win.on('restore', () => this.refreshAgentOverlay())
    win.on('hide', () => this.refreshAgentOverlay())
    win.on('show', () => this.refreshAgentOverlay())
    win.on('enter-full-screen', () => this.refreshAgentOverlay())
    win.on('leave-full-screen', () => this.refreshAgentOverlay())
    win.once('closed', () => this.agentOverlay?.destroy())
  }

  private ensureAgentOverlay(): AgentOverlayView {
    if (this.agentOverlay !== null) return this.agentOverlay
    this.agentOverlay = new AgentOverlayView(
      this.win,
      {
        action: (action, tabId) => this.agentOverlayAction(action, tabId),
        restoreFocus: () => this.activePageContents()?.focus()
      },
      agentOverlayLabels(this.uiLanguage?.() ?? 'zh-CN')
    )
    return this.agentOverlay
  }

  /**
   * What the page in front should carry: the dock over it, and (from later batches) its edge. One
   * entry point, because five events - a tab switch, a presence change, a run's step, a layout change,
   * and a card opening - all change the same answer.
   */
  private refreshAgentOverlay(): void {
    if (this.win.isDestroyed()) return
    const active = this.activeId === null ? undefined : this.tabs.get(this.activeId)
    const area = active === undefined ? null : this.pageAreaFor(active.id)
    const covered = this.quickLook !== null || this.selectionCard !== null
    const run: AgentRunView = this.agentRunSource?.() ?? {
      active: false,
      tabId: null,
      startedAt: 0,
      step: null
    }
    const presence = active === undefined ? undefined : presenceOf(this.presence.get(active.id) ?? 'idle')
    let state: AgentDockState | null = null
    if (active !== undefined) {
      const tab = {
        id: active.id,
        title: active.title,
        url: active.displayUrl || active.url,
        agent: active.agent,
        agentOwned: active.agentOwned
      }
      state = dockStateFor({ tab, presence, run, covered })
    }
    const windowReady =
      this.win.isVisible() && !this.win.isMinimized() && !this.win.isFullScreen()
    const edge =
      active === undefined || !windowReady || this.pageHidden || covered
        ? null
        : edgeToneFor({
            tab: { id: active.id, agent: active.agent, agentOwned: active.agentOwned },
            presence,
            run
          })
    this.setEdge(active?.id ?? null, edge)
    this.syncCursor(active, windowReady && !this.pageHidden && !covered)
    if (state !== null) this.ensureAgentOverlay()
    this.agentOverlay?.update(area, state, covered, this.pageHidden)
  }

  /** The glow follows one page at a time; the tab it leaves is cleared before the next one is painted. */
  private setEdge(tabId: number | null, tone: AgentEdgeTone | null): void {
    if (this.edgeTabId !== null && this.edgeTabId !== tabId) {
      this.pageViews.get(this.edgeTabId)?.setEdge(null)
    }
    this.edgeTabId = tabId
    if (tabId !== null) this.pageViews.get(tabId)?.setEdge(tone)
  }

  /**
   * One cursor at a time, on the page in front, only where the agent may drive. Switching tabs puts
   * it away rather than moving it onto a page the agent is not working on; coming back restores it at
   * the point it last held there.
   */
  private syncCursor(
    tab: { id: number; agent: boolean; agentOwned: boolean } | undefined,
    allowed: boolean
  ): void {
    const point = tab === undefined ? undefined : this.cursorPoints.get(tab.id)
    const wanted =
      tab !== undefined &&
      allowed &&
      !this.cursorDismissed &&
      point !== undefined &&
      (tab.agent || tab.agentOwned)
    if (!wanted) {
      if (this.cursorTabId !== null) this.pageViews.get(this.cursorTabId)?.hideCursor()
      this.cursorTabId = null
      return
    }
    if (this.cursorTabId === tab.id) return
    if (this.cursorTabId !== null) this.pageViews.get(this.cursorTabId)?.hideCursor()
    this.cursorTabId = tab.id
    void this.pageViews.get(tab.id)?.setCursor(point, point, false, 0)
  }

  /** A CDP mouse command: the picture follows the input, never precedes it by a guess. */
  private noteAgentPoint(tabId: number, point: CursorPoint, press: boolean): Promise<void> {
    const previous = this.cursorPoints.get(tabId)
    this.cursorPoints.set(tabId, point)
    this.lastAgentPointAt = Date.now()
    this.cursorDismissed = false
    const record = this.tabs.get(tabId)
    if (
      record === undefined ||
      tabId !== this.activeId ||
      (!record.agent && !record.agentOwned) ||
      this.pageHidden ||
      this.quickLook !== null ||
      this.selectionCard !== null ||
      !this.win.isVisible() ||
      this.win.isMinimized() ||
      this.win.isFullScreen()
    ) {
      return Promise.resolve()
    }
    this.cursorTabId = tabId
    const from = previous ?? point
    return this.pageViews.get(tabId)?.setCursor(point, from, press, glideMs(Math.hypot(point.x - from.x, point.y - from.y))) ?? Promise.resolve()
  }

  /** The user's own pointer on the tiny arrow: away until the agent next moves. */
  private dismissCursor(): void {
    this.cursorDismissed = true
    if (this.cursorTabId !== null) this.pageViews.get(this.cursorTabId)?.hideCursor()
    this.cursorTabId = null
  }

  /** Where a page's site icon is read from, and where a page's declaration is recorded. Both injected. */
  private faviconSource: ((pageUrl: string) => string | null) | null = null
  private faviconSink: ((pageUrl: string, icons: readonly string[]) => void) | null = null

  setFaviconSource(source: (pageUrl: string) => string | null): void {
    this.faviconSource = source
  }

  setFaviconSink(sink: (pageUrl: string, icons: readonly string[]) => void): void {
    this.faviconSink = sink
  }

  /** An icon finished downloading: redraw the tab list so the real one replaces the placeholder. */
  refreshIcons(): void {
    this.publish()
  }

  /** The box of a page that is on screen, or null. Split panes are already separate views. */
  private boundsOfPage(contents: Electron.WebContents): Rect | null {
    for (const record of this.tabs.values()) {
      if (record.view.webContents === contents) {
        return record.view.getVisible() ? record.view.getBounds() : null
      }
    }
    return null
  }

  /**
   * Bring back a saved session. Ownership is part of the saved state, not a detail the caller may
   * drop: a tab the agent opened must come back owned by the agent, or `handBackTab()` would refuse
   * it and the agent would lose access to its own tab after a restart.
   */
  restore(tabs: readonly (RestorableTab | string)[], activeIndex: number, groups: readonly TabGroupInfo[] = []): void {
    if (this.restored) return
    this.restored = true
    this.adoptGroups(groups)
    if (tabs.length === 0) {
      this.createTab({ active: true })
      return
    }
    const last = Math.max(0, Math.min(activeIndex, tabs.length - 1))
    tabs.forEach((entry, index) => {
      // A bare URL still restores, as a user tab: that is what every writer before ownership meant.
      const tab = typeof entry === 'string' ? { url: entry } : entry
      const options: CreateTabOptions = { url: tab.url, active: index === last }
      if (tab.agent !== undefined) options.agent = tab.agent
      if (tab.owner !== undefined) options.owner = tab.owner
      if (tab.openedBy !== undefined) options.openedBy = tab.openedBy
      if (tab.group !== undefined) options.group = tab.group
      if (tab.pinned === true) options.pinned = true
      if (tab.groupId !== undefined) options.groupId = tab.groupId
      this.createTab(options)
    })
  }

  /**
   * Take the group list from a session file, and keep new ids from colliding with the old ones.
   *
   * Sanitised rather than trusted: this list came from disk, and an id-less or duplicate group would
   * either be unreachable or make two sections answer the same id.
   */
  private adoptGroups(raw: readonly TabGroupInfo[]): void {
    const groups = sanitizeGroups(raw)
    this.groups.length = 0
    this.groups.push(...groups)
    let highest = 0
    for (const group of groups) {
      const match = /^g(\d+)$/.exec(group.id)
      if (match !== null) highest = Math.max(highest, Number(match[1]))
    }
    this.nextGroupId = highest + 1
  }

  createTab(options: CreateTabInput = {}, profileIdOverride?: string): TabInfo {
    const id = nextTabId()
    const url = options.url || NEW_TAB_URL
    // A shell page (`aster://skills`) is a tab with no document: the view below exists because a tab has
    // one, but it is never loaded and never put in front, and the shell draws the page in its rectangle.
    const shellPage = shellPageOf(url)
    const agent = options.agent === true
    const isPrivate = options.private === true || this.defaultPrivate

    // A partition without the `persist:` prefix lives in memory only: no cookies on disk, no cache on
    // disk, and nothing to inherit from the normal session. `cache: false` on top of that is what
    // makes the in-memory claim true for the page cache as well. A private *window* supplies its own
    // partition; a private tab in a regular window uses the shared in-memory one.
    const privateSession = isPrivate ? (this.sources.privateSessionFrom()?.() ?? privateSessionFor()) : undefined
    // A private tab belongs to no profile. Every other tab belongs to the space on screen's profile, or
    // to the profile an agent's run was started in (index.ts captures that when the prompt arrives).
    const profileId = isPrivate ? null : profileIdOverride ?? this.currentProfileId()
    const tabSession = privateSession ?? this.profileSession(profileId ?? DEFAULT_PROFILE_ID)
    const group = options.group ?? (agent ? 'Agent work' : 'Workspace')
    const openedBy = options.openedBy ?? (agent ? (options.owner ?? ownerForAgent(process.pid)) : undefined)
    // A pinned tab has no user group: the fixed strip is its own place, and a group header that counted
    // tabs it does not draw would be a lie in the only number the header carries.
    const pinned = options.pinned === true
    const groupId = pinned ? '' : options.groupId ?? ''
    // A page-opened window comes with its own contents, already in the opener's session and process.
    // Adopting it is what keeps `window.opener` alive; the webPreferences below only apply to a view
    // whose page has not been made yet. A destroyed one cannot be adopted, and falls through to a
    // normal tab so the click still lands somewhere.
    const adopted = options.webContents !== undefined && !options.webContents.isDestroyed()
      ? options.webContents
      : undefined
    const view = adopted === undefined
      ? new WebContentsView({
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            spellcheck: true,
            autoplayPolicy: 'user-gesture-required',
            // Private tabs get their own in-memory session; everything else gets the session of the space's
            // profile. Passing it explicitly is what makes `split` reachable at all - a view without a
            // session silently uses the default one, which is the thing both the split and profiles exist to stop.
            session: tabSession,
            // The page-side entry: one frozen name on internal pages and a selection relay, nothing at all on a real site. The
            // whitelist is in the preload itself, so this line cannot widen the surface by being wrong.
            preload: join(__dirname, '../preload/page.js')
          }
        })
      : new WebContentsView({ webContents: adopted })

    // A tab's webContents is where the keyboard actually is: this view takes focus as soon as the
    // page is clicked, and before-input-event fires on the focused webContents, not on the window.
    const binder = this.sources.shortcutBinderFrom() ?? shortcutBinder
    binder?.attach(view.webContents)

    const record: TabRecord = {
      id,
      view,
      // A shell page has no document to take a title from; the renderer names it from the interface's
      // own language, so the strip reads "技能" / "Skills" rather than an address.
      title: shellPage !== null ? '' : url === NEW_TAB_URL ? 'New tab' : url,
      url,
      displayUrl: url,
      loading: shellPage === null,
      shellPage,
      canGoBack: false,
      canGoForward: false,
      agent,
      agentOwned: agent,
      owner: options.owner ?? 'user',
      ...(openedBy === undefined ? {} : { openedBy }),
      group,
      color: agent ? AGENT_TAB_COLOR : USER_TAB_COLOR,
      crashed: false,
      muted: false,
      private: isPrivate,
      profileId,
      pinned,
      groupId,
      suspendedUrl: null,
      lastActiveAt: Date.now()
    }
    this.tabs.set(id, record)
    this.bindTab(record)
    // Private tabs are outside media sniffing for the same reason they are outside the agent: a list of
    // what a private page loaded is the page. A shell page loads nothing, so there is nothing to watch.
    if (!isPrivate && shellPage === null) this.mediaWatchSink?.(id, view.webContents, record.title)
    // A private tab is not collected for the same reason it is not in `list_tabs`: a record of what the
    // page asked for is the page. Shell pages are not collected either: this is the app's own UI
    // renderer, and a debugger on the surface the user is looking at is a new failure mode bought for
    // nothing. The agent's own tabs get their capture warmed in `openAgentTab` instead.
    if (!isPrivate && shellPage === null) this.networkLog?.watch(id, view.webContents)
    // Chrome extension bookkeeping, for the Default profile only: extensions live in that profile's
    // session and must not be able to name (or read) a page that is signed in somewhere else.
    if (this.extensionVisible && !isPrivate && shellPage === null && profileId === DEFAULT_PROFILE_ID) extensionTabs?.addTab(view.webContents, this.win)

    // A page is about to exist, so the budget is asked *before* the renderer is asked for: the tab that
    // must make room is suspended here, not after a twenty-first process has already started. Agent tabs
    // need this line most and used to have none: they are created inactive, so `activate` - the only
    // caller of the budget until now - never ran for them, and twelve agent tabs meant twelve renderers
    // while the policy's own agent budget said ten (measured, #73).
    if (options.agent === true && !isPrivate && shellPage === null) this.applyWakeBudget(id)

    // The contents are captured before loading: a tab or window closed mid-load leaves `view.webContents`
    // gone by the time this catch runs, and asking it whether it is destroyed throws instead of answering.
    const loading = view.webContents
    // An adopted page is already navigating, started by the window.open that asked for it; calling
    // loadURL again would cancel that navigation and send the request twice. A shell page has nothing to
    // load: its address is a name for a page the shell draws, and `aster://` answering it would be a
    // second copy of the same screen.
    if (adopted === undefined && shellPage === null) {
      void loading.loadURL(url).catch((error: unknown) => {
        if (!loading.isDestroyed() && !String(error).includes('ERR_ABORTED')) {
          record.crashed = true
          record.loading = false
          this.publish()
        }
      })
    }

    if (options.active !== false) this.activate(id)
    this.publish()
    this.scheduleSave()
    return this.info(record)
  }

  /**
   * The tab for a page-opened window: the page's own contents adopted into a view, in front when the
   * disposition asked for it.
   *
   * It takes the opener rather than only its id because the new page is in the opener's world: the same
   * profile and session (Electron made the contents from them), the same group, and the same owner - a
   * page an agent's tab opened is part of the agent's work, not a stray tab of the user's. A missing or
   * destroyed contents is not a failure: `createTab` then makes a normal tab and loads the url, so the
   * click still lands somewhere instead of silently doing nothing.
   */
  private adoptOpenTab(
    opener: TabRecord,
    url: string,
    active: boolean,
    contents: WebContents | undefined
  ): TabRecord {
    const created = this.createTab(
      {
        url: url === '' ? 'about:blank' : url,
        active,
        private: opener.private,
        agent: opener.agent,
        owner: opener.owner,
        ...(opener.openedBy === undefined ? {} : { openedBy: opener.openedBy }),
        group: opener.group,
        groupId: opener.groupId,
        ...(contents === undefined ? {} : { webContents: contents })
      },
      opener.profileId ?? DEFAULT_PROFILE_ID
    )
    const record = this.tabs.get(created.id)
    if (record === undefined) throw new Error('The opened tab was created but not recorded.')
    return record
  }

  /** Reload a suspended tab the moment it is looked at again. */
  private reviveSuspended(record: TabRecord): void {
    if (record.suspendedUrl === null) return
    const url = record.suspendedUrl
    record.suspendedUrl = null
    void record.view.webContents.loadURL(url).catch(() => undefined)
  }

  /**
   * Wake the tabs that have to sleep so `id` can hold a page, and say which ones slept.
   *
   * The limit is on pages that are *loaded*, not on tabs that exist: twenty restored tabs are cheap until
   * twenty renderers are alive. `planWake` decides (and is testable); this only carries it out, because a
   * module that calls `webContents` cannot be tested without the thing under test.
   *
   * A plan that queues is not retried here: the caller is a person clicking a tab or an agent opening one,
   * and both have somewhere to report "no room". Silently ignoring it would be the defect this replaces.
   */
  private applyWakeBudget(id: number): string[] {
    // The mapping lives in `wake-tab-view` because that is where both bugs were: `pinned: false` for
    // every tab, then `includes(record.suspendedUrl ?? '')`, which for an awake tab is `includes('')`
    // and therefore false for every real pin. Both looked right and neither had a failing test.
    const pinnedTabUrls = [...this.tabs.values()]
      .filter((record) => record.pinned && record.suspendedUrl === null && record.url.trim() !== '')
      .map((record) => record.url)
    const tabs: WakeTab[] = wakeTabView(
      [...this.tabs.values()].map((record) => ({
        id: record.id,
        agent: record.agent,
        suspendedUrl: record.suspendedUrl,
        url: record.url,
        lastActiveAt: record.lastActiveAt
      })),
      // Two kinds of pin protect a page: a url the person saved in the fixed strip, and a *tab* the person
      // pinned. The second is a live page with no saved url, so it is added from the records themselves.
      [...(this.pinnedUrls?.() ?? []), ...pinnedTabUrls]
    )
    const target = tabs.find((tab) => tab.id === String(id))
    // The tab being woken is reported as asleep before the plan runs, because that is the question being
    // asked ("may it wake?") - and `already-awake` is an answer, not a failure.
    if (target !== undefined) target.awake = false
    const plan = planWake(tabs, String(id), DEFAULT_WAKE_LIMITS)

    if (plan.outcome !== 'wake') {
      // Said out loud. The first version of this returned `[]` for both `queue` and `refuse`, so a person
      // clicking a tab got nothing at all - no switch, no message, no trace. (Found by review, not by a
      // test: the module is tested, the call site was not.)
      // A person clicked a tab. Saying nothing - which the first version did for both `queue` and
      // `refuse` - makes the click look broken. The note is a system notification rather than anything
      // inside the window, because the window's appearance is frozen this round and the tab strip has
      // nowhere to put a sentence.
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
    // `planWake` spends a slot per victim; a victim that cannot actually be put to sleep (a blank page, an
    // internal page) frees nothing, so the next candidate is tried rather than the budget silently staying
    // over its limit.
    const fallback = tabs
      .filter((tab) => tab.awake && tab.id !== String(id) && !tab.pinned)
      .sort((a, b) => a.lastActiveAt - b.lastActiveAt)
      .map((tab) => tab.id)
    for (const victimId of [...candidates, ...fallback]) {
      if (slept.length >= plan.suspend.length) break
      if (slept.includes(victimId)) continue
      const record = this.tabs.get(Number(victimId))
      if (!record || record.suspendedUrl !== null) continue
      const url = record.view.webContents.isDestroyed() ? '' : record.view.webContents.getURL()
      // `about:blank` is not a page to come back to. A tab sitting on it has nothing worth suspending:
      // storing it would make the tab wake up blank, and the list would then report `about:blank` as its
      // address - the hole #6 closed for the idle sweep, reachable here now that agent tabs ask the
      // budget at creation. With the about:blank warm-up before a page loads (#63), a sibling agent tab
      // opened moments earlier is exactly in that window, so "suspended" would mean "lost the url".
      if (url === '' || url === 'about:blank' || url.startsWith('aster://')) {
        skipped.push(victimId)
        continue
      }
      record.suspendedUrl = url
      void record.view.webContents.loadURL('about:blank').catch(() => undefined)
      slept.push(victimId)
    }
    if (skipped.length > 0) {
      // The count is reported because the plan and the outcome can disagree: "three were supposed to sleep"
      // and "two did" is the kind of difference that is invisible until the machine swaps.
      console.warn(`[wake] ${skipped.length} planned victim(s) had nothing to suspend: ${skipped.join(', ')}`)
    }
    if (slept.length > 0) console.log(`[wake] suspended ${slept.length} tab(s) to make room for #${id}`)
    return slept
  }

  /**
   * What the sleep planner needs, in its own words.
   *
   * Gathered here rather than in the handler because every field is a tab fact the manager already knows, and a
   * handler that re-derives "is it pinned" from two places is how the plan and the record drift apart.
   */
  sleepCandidates(activeId: number | null): Array<{
    id: string
    url: string
    suspended: boolean
    pinned: boolean
    active: boolean
    agent: boolean
    lastActiveAt: number
  }> {
    return [...this.tabs.values()].map((record) => ({
      id: String(record.id),
      url: record.suspendedUrl ?? record.view.webContents.getURL(),
      suspended: record.suspendedUrl !== null,
      pinned: (this.pinnedUrls?.() ?? []).includes(record.suspendedUrl ?? record.url),
      active: record.id === activeId,
      agent: record.agent,
      lastActiveAt: record.lastActiveAt
    }))
  }

  /**
   * Puts one tab to sleep, storing the url it must come back to.
   *
   * The url is the caller's, from the plan: re-reading it here would let a tab that navigated between planning
   * and executing wake up somewhere the person never saw.
   */
  sleepTab(id: number, url: string): boolean {
    const record = this.tabs.get(id)
    if (!record || record.suspendedUrl !== null) return false
    record.suspendedUrl = url
    void record.view.webContents.loadURL('about:blank').catch(() => undefined)
    return true
  }

  /**
   * Puts the selection bar into every document a tab loads.
   *
   * Its own world, because the bar is our UI drawn over somebody else's page: in the main world the page's own
   * scripts could read it and rewrite it, and "the page changed our button" is not a bug we could diagnose from
   * a screenshot.
   *
   * A page whose CSP refuses the injection simply has no bar. That is the designed outcome, not a failure to
   * report: a half-drawn bar over someone else's content reads as "the page is broken".
   */
  installSelectionBar(id: number): void {
    const record = this.tabs.get(id)
    if (!record || record.view.webContents.isDestroyed()) return
    const contents = record.view.webContents
    void contents
      .executeJavaScriptInIsolatedWorld(SELECTION_WORLD, [{ code: selectionBarInstallScript() }])
      .catch(() => undefined)
  }

  /** Runs the bar's action for the tab whose page reported it. */
  selectionAction(tabId: number, action: string, text: string): { ok: boolean; message?: string } {
    const record = this.tabs.get(tabId)
    if (!record) return { ok: false, message: '标签已经关闭了' }
    if (action === 'copy') {
      clipboard.writeText(text)
      return { ok: true }
    }
    if (action === 'translate') {
      if (!record.view.webContents.isDestroyed() && isTranslatablePage(record.view.webContents.getURL())) {
        this.openSelectionTranslation(text)
      }
      return { ok: true }
    }
    return { ok: true }
  }

  /**
   * The card's rectangle, or null when the page is gone.
   *
   * The selection arrives in CSS pixels relative to the page's viewport; a `WebContentsView` is placed
   * in window coordinates. A zoomed page's CSS pixel is more than one window pixel, so the box is
   * scaled by the view's zoom factor - the same conversion Quick Look's origin uses.
   */
  private selectionCardRect(record: TabRecord, css: SelectionRect): Rect | null {
    const area = this.pageAreaFor(record.id)
    if (area === null || record.view.webContents.isDestroyed()) return null
    const bounds = record.view.getBounds()
    const zoom = record.view.webContents.getZoomFactor()
    return placeSelectionCard(
      { x: bounds.x + css.x * zoom, y: bounds.y + css.y * zoom, width: css.width * zoom, height: css.height * zoom },
      area
    )
  }

  /**
   * Show the result card over this tab, in its loading state.
   *
   * False means there was nothing to place it over - the tab closed, another tab is in front, or the
   * page has no area yet. The caller keeps its state so an Apply button that arrives later still
   * answers with a refusal instead of a crash.
   */
  showSelectionCard(tabId: number, id: string, anchor: SelectionRect): boolean {
    const record = this.tabs.get(tabId)
    if (!record || record.id !== this.activeId || this.contentBounds === null) return false
    const rect = this.selectionCardRect(record, anchor)
    if (rect === null) return false
    this.closeSelectionCard()
    let created: SelectionCardView
    created = new SelectionCardView(
      {
        window: this.win,
        onClosed: () => {
          if (this.selectionCard === created) {
            this.selectionCard = null
            this.selectionCardParentId = null
            this.selectionCardAnchor = null
          }
          if (!this.pageHidden) this.activePageContents()?.focus()
        }
      },
      {
        id,
        tabId,
        rect,
        url: selectionCardUrl(id),
        session: session.defaultSession
      }
    )
    this.selectionCard = created
    this.selectionCardParentId = tabId
    this.selectionCardAnchor = anchor
    return true
  }

  /** Reload the card's document after the answer or an apply result changed what it says. */
  reloadSelectionCard(id: string, url: string): void {
    if (this.selectionCard?.id !== id) return
    this.selectionCard.reload(url)
  }

  closeSelectionCard(id?: string): void {
    const card = this.selectionCard
    if (card === null) return
    if (id !== undefined && card.id !== id) return
    this.selectionCard = null
    this.selectionCardParentId = null
    this.selectionCardAnchor = null
    card.close()
  }

  /**
   * Put rewritten text into the page's focused field, and answer with the page's verdict.
   *
   * The page script owns the target: it saved the range when the bar was drawn and repeats the
   * password check at the moment of writing. Main focuses the page first because clicking the card
   * moved keyboard focus to a different view; without that, `execCommand` would target nothing.
   */
  applySelectionWrite(tabId: number, mode: SelectionWriteMode, text: string): Promise<string> {
    const record = this.tabs.get(tabId)
    if (!record || record.view.webContents.isDestroyed()) return Promise.resolve('no-target')
    const contents = record.view.webContents
    contents.focus()
    return contents
      .executeJavaScriptInIsolatedWorld(SELECTION_WORLD, [{ code: selectionBarWriteScript(mode, text) }])
      .then((answer: unknown) => (typeof answer === 'string' ? answer : 'exec-failed'))
      .catch(() => 'exec-failed')
  }

  private relayoutSelectionCard(): void {
    const parentId = this.selectionCardParentId
    const card = this.selectionCard
    if (parentId === null || card === null || this.selectionCardAnchor === null) return
    const record = this.tabs.get(parentId)
    if (record === undefined) {
      this.closeSelectionCard()
      return
    }
    const rect = this.selectionCardRect(record, this.selectionCardAnchor)
    if (rect !== null) card.relayout(rect)
  }

  /** A tab's page as a data url, for the hover card. Null when the page cannot be captured. */
  async capturePage(id: number, width: number): Promise<string | null> {
    const record = this.tabs.get(id)
    if (!record || record.view.webContents.isDestroyed()) return null
    try {
      const image = await record.view.webContents.capturePage({ x: 0, y: 0, width, height: Math.round(width * 0.62) })
      return image.isEmpty() ? null : image.toDataURL()
    } catch {
      return null
    }
  }

  /**
   * A tab's web contents, for the one caller that has to ask the session about its connection.
   *
   * Narrower than handing out the record: the certificate question needs `webContents.session`, and nothing
   * else on this path should be able to reach a tab's internals through it.
   */
  /**
   * The tab a `webContents` id belongs to, or null when it is not one of ours.
   *
   * Needed because an IPC `event.sender` is a webContents, and every action of the selection bar arrives that
   * way: without this the handler would have to guess a tab from the payload, and a page can put anything in
   * a payload. The lookup answers with what the tab really is.
   */
  tabIdOfWebContents(contentsId: number): number | null {
    for (const record of this.tabs.values()) {
      if (record.view.webContents.isDestroyed()) continue
      if (record.view.webContents.id === contentsId) return record.id
    }
    return null
  }

  /** The tab whose view is this webContents, for extension APIs that name tabs by webContents id. */
  tabForWebContents(contentsId: number): TabInfo | null {
    const id = this.tabIdOfWebContents(contentsId)
    if (id === null) return null
    const record = this.tabs.get(id)
    // Private pages are not the extension system's: ECE never registers them, and a lookup here is
    // what an extension API uses to decide whether a tab id is real.
    return record === undefined || record.private ? null : this.info(record)
  }

  /**
   * Put tabs into a group (`groupId`) or take them out of one (`null`).
   *
   * Pinned tabs are skipped: they live in the fixed strip, which is outside every group, so moving one
   * into a group would be a state the tab strip cannot draw. A private tab is skipped too: extensions
   * never see it, so they cannot name it.
   */
  assignGroup(contentsIds: readonly number[], groupId: string | null): boolean {
    if (groupId !== null && !this.groups.some((group) => group.id === groupId)) return false
    const wanted = new Set(contentsIds)
    let changed = false
    for (const tab of this.tabs.values()) {
      if (tab.private || tab.pinned || tab.view.webContents.isDestroyed()) continue
      if (!wanted.has(tab.view.webContents.id)) continue
      const next = groupId ?? ''
      if (tab.groupId !== next) {
        tab.groupId = next
        changed = true
      }
    }
    if (changed) {
      this.publish()
      this.scheduleSave()
    }
    return changed
  }

  /** Whether a group holds a tab extensions can see (a private-only group is not theirs). */
  groupVisible(groupId: string): boolean {
    for (const tab of this.tabs.values()) {
      if (tab.groupId === groupId && !tab.private && !tab.view.webContents.isDestroyed()) return true
    }
    return false
  }

  /** A tab's viewport in CSS pixels, for placing something over the page. Null when there is no tab. */
  viewportOf(id: number): { width: number; height: number } | null {
    const record = this.tabs.get(id)
    if (!record || record.view.webContents.isDestroyed()) return null
    const bounds = record.view.getBounds()
    return { width: bounds.width, height: bounds.height }
  }

  webContentsOf(id: number): Electron.WebContents | null {
    const record = this.tabs.get(id)
    if (!record || record.view.webContents.isDestroyed()) return null
    return record.view.webContents
  }

  /** The OS process behind a tab, so CPU samples can be attributed to it. */
  processIdOf(id: number): number | null {
    const record = this.tabs.get(id)
    if (!record || record.view.webContents.isDestroyed()) return null
    try {
      return record.view.webContents.getOSProcessId()
    } catch {
      return null
    }
  }

  /** The tab id a process id belongs to, when it is one of ours. */
  tabIdOfProcess(pid: number): number | null {
    for (const record of this.tabs.values()) {
      if (this.processIdOf(record.id) === pid) return record.id
    }
    return null
  }

  activate(id: number): TabInfo | null {
    const record = this.tabs.get(id)
    if (!record) return null
    // Bringing a tab to the front is the person looking at it. If a finished round left an unread result
    // behind (`done`), this is the moment it stops being unread - the machine is told with an event rather
    // than having its state written here, so `done` keeps exactly one way out (see the table row).
    if (this.presence.get(id) === 'done') void this.applyPresence(id, 'user:seen')
    // A card belongs to the page it was opened over. Switching tabs is leaving that page, so the card
    // goes before the next page is put in front - a hidden card kept per tab would be six renderers for
    // a glance, and the memory this browser is careful about.
    this.discardQuickLook()
    this.closeSelectionCard()
    for (const tab of this.tabs.values()) {
      if (tab.id !== id) this.win.contentView.removeChildView(tab.view)
    }
    // A shell page loads nothing, so there is no page to make room for: waking (and sleeping) other tabs
    // to host it would cost a real page its memory for nothing.
    if (record.shellPage === null) this.applyWakeBudget(id)
    // A shell page keeps its view out of the window: the page is the shell's own DOM, and a native view
    // covering the same rectangle would paint over it. Everything below that touches the page contents -
    // focus, bounds, extensions, the suspend/revive pair - has nothing to act on, so it is skipped rather
    // than called on a view nobody can see.
    if (record.shellPage === null) {
      this.win.contentView.addChildView(record.view)
      record.view.setBackgroundColor('#ffffff') // colour-literal:ok #ffffff --surface: arbitrary sites are mostly white, so a blue wait behind a white page would flash twice
    } else {
      this.win.contentView.removeChildView(record.view)
    }
    this.activeId = id
    record.lastActiveAt = Date.now()
    if (this.extensionVisible && !record.private && record.shellPage === null && record.profileId === DEFAULT_PROFILE_ID) extensionTabs?.selectTab(record.view.webContents)
    this.reviveSuspended(record)
    if (record.shellPage === null) {
      if (this.contentBounds) this.applyBounds(record.view)
      record.view.webContents.focus()
    } else {
      // The keyboard belongs to the shell while one of its pages is in front, or the address bar and
      // Escape would go to a hidden view nobody is looking at.
      this.win.webContents.focus()
    }
    this.linkStatus.pageChanged()
    this.linkStatus.raise()
    this.refreshAgentOverlay()
    this.publish()
    this.scheduleSave()
    return this.info(record)
  }

  /**
   * The box a page occupies: the whole content area, or one half of a split.
   *
   * The card is laid out inside this rectangle rather than the window's: a card 80 % of the window wide
   * over a pane that is half the window would cover its neighbour.
   */
  private pageAreaFor(id: number | null): Rect | null {
    if (this.contentBounds === null) return null
    const layout = this.splitId === null ? null : splitRects(this.contentBounds)
    if (layout === null || id === null) return this.contentBounds
    return this.tabs.get(this.splitId ?? -1)?.id === id ? layout.right : layout.left
  }

  /**
   * Open `url` in a card over the page, instead of a tab.
   *
   * The page is the tab's own: same profile, same session, same login. The card is not in the tab list
   * and the agent cannot see it - it exists for as long as somebody is glancing at it.
   */
  openQuickLook(url: string, options: { parentId?: number; origin?: Rect | null } = {}): boolean {
    const parentId = options.parentId ?? this.activeId
    const record = parentId === null ? undefined : this.tabs.get(parentId)
    if (record === undefined || record === null || record.view.webContents.isDestroyed()) return false
    if (!/^https?:/i.test(url)) return false
    const area = this.pageAreaFor(record.id)
    if (area === null) return false

    this.discardQuickLook()
    this.closeSelectionCard()
    let created: QuickLookView
    created = new QuickLookView(
      {
        window: this.win,
        onClosed: () => {
          // The animated close reports back here; a replaced card whose own close arrives late must not
          // reclaim the state the newer one owns.
          if (this.quickLook !== created) return
          this.quickLook = null
          this.quickLookParentId = null
          const parent = this.tabs.get(record.id)
          if (parent !== undefined) this.applyBounds(parent.view)
          this.linkStatus.setCovered(this.pageHidden)
          this.refreshAgentOverlay()
          if (!this.pageHidden) this.activePageContents()?.focus()
        },
        openAsTab: (address) => {
          this.createTab({ url: address, active: true })
        }
      },
      {
        url,
        origin: options.origin ?? null,
        area,
        parent: record.view.webContents,
        session: record.private ? privateSessionFor() : this.profileSession(record.profileId ?? DEFAULT_PROFILE_ID),
        controlsUrl: QUICK_LOOK_CONTROLS_URL
      }
    )
    this.quickLook = created
    this.quickLookParentId = record.id
    this.applyBounds(record.view)
    this.linkStatus.setCovered(true)
    this.refreshAgentOverlay()
    return true
  }

  /** What the card's two controls ask for. Close and Open as tab both arrive from its controls page. */
  quickLookAction(action: 'close' | 'promote'): void {
    if (action === 'promote') this.quickLook?.promote()
    else this.quickLook?.close()
  }

  /**
   * A link was clicked in a tab: open the card, growing from the link's box.
   *
   * The box arrives in CSS pixels relative to the page's viewport, which is what a page can honestly
   * report. A zoomed page's CSS pixel is more than one window pixel, so the box is scaled by the view's
   * zoom factor before it becomes an origin; without that the card grows from a corner of the link.
   */
  openQuickLookFromClick(
    tabId: number,
    url: string,
    rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  ): boolean {
    const record = this.tabs.get(tabId)
    if (!record || record.id !== this.activeId || !record.view.getVisible()) return false
    const bounds = record.view.getBounds()
    const zoom = record.view.webContents.isDestroyed() ? 1 : record.view.webContents.getZoomFactor()
    return this.openQuickLook(url, {
      parentId: tabId,
      origin: {
        x: bounds.x + rect.x * zoom,
        y: bounds.y + rect.y * zoom,
        width: rect.width * zoom,
        height: rect.height * zoom
      }
    })
  }

  /** The "open links in a Quick Look" setting changed, or a page was just loaded: tell every page. */
  refreshLinkMode(): void {
    const enabled = this.behaviourSource?.().openLinksInQuickLook === true
    for (const record of this.tabs.values()) {
      const wc = record.view.webContents
      if (!wc.isDestroyed()) wc.send(LINK_MODE_CHANNEL, enabled)
    }
  }

  private discardQuickLook(): void {
    const look = this.quickLook
    if (look === null) return
    const parentId = this.quickLookParentId
    this.quickLook = null
    this.quickLookParentId = null
    look.discard()
    const parent = parentId === null ? undefined : this.tabs.get(parentId)
    if (parent !== undefined) this.applyBounds(parent.view)
    this.linkStatus.setCovered(this.pageHidden)
    this.refreshAgentOverlay()
  }

  /**
   * Close every tab except the one the user is looking at, and say what could be put back.
   *
   * The decision is `planClear` (tested, no Electron in it); this carries it out. The active tab always
   * stays, and so do pinned tabs - "close the others" is not a request to throw away the things somebody
   * said to keep.
   *
   * The snapshot goes back to the caller rather than being kept here: the renderer already has a
   * closed-tab stack behind `tabs:reopen`, and an undo that lives in a second place would be a second
   * behaviour to learn. Thirty seconds is `planClear`'s window; the stack keeps the tabs until it is full.
   */
  /**
   * Read one tab's own description of how it searches, so main can decide whether it is a search form.
   *
   * The reading is here rather than in the caller because the caller has no `webContents`; the deciding is
   * in `site-search.ts`, where it is tested. Returns null rather than throwing when the tab is gone: a tab
   * that closed between the click and the read is not an error worth showing anybody.
   */
  async probeSearch(id?: number): Promise<{ probe: unknown; url: string } | null> {
    const record = this.getTab(id)
    if (!record || record.view.webContents.isDestroyed()) return null
    const url = record.view.webContents.getURL()
    if (!/^https?:/i.test(url)) return null
    try {
      const probe = await record.view.webContents.executeJavaScript(SEARCH_PROBE_SCRIPT, true)
      return { probe, url }
    } catch {
      // A page that refuses to be read has no learned search. Silence upward, not an exception.
      return null
    }
  }

  closeOtherTabs(pinnedUrls: readonly string[] = []): { closed: number; restorable: Array<{ url: string; title: string }> } {
    const tabs = [...this.tabs.values()]
    const activeId = this.activeId
    const plan = planClear(
      tabs.map((record) => ({
        id: String(record.id),
        url: record.suspendedUrl ?? record.url,
        title: record.title,
        active: record.id === activeId,
        pinned: record.pinned || pinnedUrls.includes(record.suspendedUrl ?? record.url),
        agent: record.agent
      })),
      'others'
    )
    const restorable: Array<{ url: string; title: string }> = []
    for (const entry of plan.restore) {
      // Recorded before the close: afterwards main no longer knows the tab existed, and a snapshot taken
      // then is a list of things that cannot be reopened.
      if (entry.url !== '' && !entry.url.startsWith('aster://')) restorable.push({ url: entry.url, title: entry.title })
      this.closeTab(Number(entry.id))
    }
    if (plan.kept.length > 0) console.log(`[tabs] closeOthers kept ${plan.kept.length} tab(s): ${plan.kept.map((entry) => entry.why).join(', ')}`)
    return { closed: plan.close.length, restorable }
  }

  /**
   * Close the tabs a run opened, as one answer: what closed and what can be reopened. Refused tabs
   * (pinned, taken over, already gone) are simply not in the count - the offer already excluded them,
   * and this second check is the one that runs after the user may have changed their mind.
   */
  closeRunTabs(tabIds: readonly number[]): { closed: number; restorable: Array<{ url: string; title: string }> } {
    const restorable: Array<{ url: string; title: string }> = []
    let closed = 0
    for (const id of tabIds) {
      const record = this.tabs.get(id)
      if (record === undefined || !record.agent || record.pinned) continue
      const url = record.suspendedUrl ?? record.url
      if (url !== '' && !url.startsWith('aster://') && url !== 'about:blank') {
        restorable.push({ url, title: record.title || url })
      }
      this.closeTab(id)
      closed += 1
    }
    return { closed, restorable }
  }

  closeTab(id: number): void {
    const record = this.tabs.get(id)
    if (!record) return
    if (this.quickLookParentId === id) this.discardQuickLook()
    if (this.selectionCardParentId === id) this.closeSelectionCard()
    this.rememberClosed(record)
    if (this.extensionVisible && !record.private && record.profileId === DEFAULT_PROFILE_ID) {
      extensionTabs?.removeTab(record.view.webContents)
      extensionTabs?.tabClosed()
    }
    // A closed tab has no presence: keeping it would be a state about something that no longer exists.
    if (this.presence.delete(id)) this.emitPresence()
    // The dialog is about one tab; if that tab is gone, the question is gone with it.
    if (this.hangState.tabId === id) {
      this.clearHangTimer()
      this.hangState = initialHangState()
      this.publishHang()
    }
    if (this.splitId === id) this.splitId = null
    this.withdrawTabPermissions(id)
    // The buffer dies with the tab: it was never on disk, and an id reused later must not inherit it.
    this.networkLog?.forget(id)
    const remaining = [...this.tabs.values()].filter((tab) => tab.id !== id)
    this.tabs.delete(id)
    this.win.contentView.removeChildView(record.view)
    if (!record.view.webContents.isDestroyed()) record.view.webContents.close()
    this.linkStatus.pageChanged()
    this.refreshAgentOverlay()

    if (this.activeId === id) {
      const next = remaining.findLast((tab) => !tab.agent) ?? remaining.at(-1)
      this.activeId = null
      if (next) this.activate(next.id)
      else if (!this.replacingTabs) this.createTab({ active: true })
    }
    this.publish()
    this.scheduleSave()
  }

  /**
   * One entry in the closed stack, read off the record before it is torn down.
   *
   * Two kinds of tab are deliberately not remembered: our own `aster://` pages, which are one keystroke away
   * and would crowd out the pages someone actually lost, and a tab that never got a url, which has nothing
   * to reopen.
   */
  private rememberClosed(record: {
    url: string
    title: string
    suspendedUrl: string | null
    private: boolean
    profileId: string | null
  }): void {
    const url = record.suspendedUrl ?? record.url
    if (url === '' || url.startsWith('aster://') || url === 'about:blank') return
    // The flag travels with the entry so extension-facing readers can leave a private page out: the
    // stack is the one place a closed private url outlives its tab.
    const entry = {
      url,
      title: record.title || url,
      closedAt: Date.now(),
      private: record.private,
      profileId: record.profileId ?? DEFAULT_PROFILE_ID
    }
    const withoutDuplicate = this.closedStack.filter((item) => item.url !== url)
    withoutDuplicate.unshift(entry)
    this.closedStack.length = 0
    this.closedStack.push(...withoutDuplicate.slice(0, BrowserManager.CLOSED_STACK_LIMIT))
  }

  /** Most recently closed first. A copy: a caller that sorts the live array would reorder the stack. */
  closedStackSnapshot(): Array<{
    url: string
    title: string
    closedAt: number
    private: boolean
    profileId: string
  }> {
    return this.closedStack.map((entry) => ({ ...entry }))
  }

  /**
   * Drop one entry from the closed stack: an extension restored it, so it is no longer something that
   * can be reopened. Without this, chrome.sessions.restore would list and reopen the same tab for ever.
   */
  forgetClosed(url: string): void {
    const index = this.closedStack.findIndex((entry) => entry.url === url)
    if (index >= 0) this.closedStack.splice(index, 1)
  }

  /**
   * The user's groups, newest last. A copy: the renderer must not be able to mutate the manager's list,
   * and the next push is the only way a change becomes visible.
   */
  listGroups(): TabGroupInfo[] {
    return copyGroups(this.groups)
  }

  createGroup(name: string, color: string): TabGroupInfo | null {
    const clean = normalizeGroupName(name)
    if (clean === '') return null
    let id = `g${this.nextGroupId++}`
    while (this.groups.some((group) => group.id === id)) id = `g${this.nextGroupId++}`
    const group: TabGroupInfo = {
      id,
      name: clean,
      color: isGroupColor(color) ? color : DEFAULT_GROUP_COLOR,
      collapsed: false
    }
    this.replaceGroups([...this.groups, group])
    return { ...group }
  }

  renameGroup(id: string, name: string): TabGroupInfo[] {
    return this.replaceGroups(withGroupName(this.groups, id, name))
  }

  setGroupColor(id: string, color: string): TabGroupInfo[] {
    return this.replaceGroups(withGroupColor(this.groups, id, color))
  }

  setGroupCollapsed(id: string, collapsed: boolean): TabGroupInfo[] {
    return this.replaceGroups(withGroupCollapsed(this.groups, id, collapsed))
  }

  /** Dissolving keeps the tabs: a group is an arrangement, and deleting the pages with it is not asked for. */
  removeGroup(id: string): TabGroupInfo[] {
    for (const tab of this.tabs.values()) {
      if (tab.groupId === id) tab.groupId = ''
    }
    return this.replaceGroups(withoutGroup(this.groups, id))
  }

  private replaceGroups(next: TabGroupInfo[]): TabGroupInfo[] {
    this.groups.length = 0
    this.groups.push(...next)
    this.publish()
    this.scheduleSave()
    return copyGroups(this.groups)
  }

  /** Pin or unpin one tab. Pinning clears group membership; the fixed strip is not inside a group. */
  setTabPinned(id: number, pinned: boolean): TabInfo | null {
    const record = this.tabs.get(id)
    if (!record) return null
    if (record.pinned !== pinned) {
      record.pinned = pinned
      if (pinned) record.groupId = ''
      this.publish()
      this.scheduleSave()
    }
    return this.info(record)
  }

  /**
   * Apply one drag.
   *
   * The decision is `planTabDrop`; this only refuses malformed input, writes the result and reorders the
   * map. `false` means the gesture changed nothing - an agent tab, an unknown id, a drop on itself - and
   * that is an answer, not an error.
   */
  moveTab(id: number, rawTarget: DropTarget): boolean {
    const target = normalizeDropTarget(rawTarget)
    if (target === null) return false
    const plan = planTabDrop(
      [...this.tabs.values()].map((record) => ({
        id: record.id,
        agent: record.agent,
        pinned: record.pinned,
        groupId: record.groupId === '' ? null : record.groupId
      })),
      id,
      target
    )
    if (plan === null) return false
    const record = this.tabs.get(id)
    if (!record) return false
    record.pinned = plan.pinned
    record.groupId = plan.pinned ? '' : plan.groupId ?? ''
    this.applyUserOrder(plan.order)
    this.publish()
    this.scheduleSave()
    return true
  }

  /** Rewrite the map's order from the user-tab order, leaving agent tabs exactly where they were. */
  private applyUserOrder(order: readonly number[]): void {
    const records = [...this.tabs.values()]
    const users = records.filter((record) => !record.agent)
    if (order.length !== users.length) return
    const queue = order.map((tabId) => this.tabs.get(tabId)).filter((record): record is TabRecord => record !== undefined && !record.agent)
    if (queue.length !== users.length) return
    let cursor = 0
    const next = new Map<number, TabRecord>()
    for (const record of records) {
      if (record.agent) {
        next.set(record.id, record)
        continue
      }
      const replacement = queue[cursor]
      cursor += 1
      if (replacement !== undefined) next.set(replacement.id, replacement)
    }
    this.tabs.clear()
    for (const [tabId, record] of next) this.tabs.set(tabId, record)
  }

  listTabs(): TabInfo[] {
    return [...this.tabs.values()].map((tab) => this.info(tab))
  }

  activeTab(): TabInfo | null {
    const active = this.activeId == null ? null : this.tabs.get(this.activeId)
    return active ? this.info(active) : null
  }

  /** The active tab of the focused window, or null: attention is only attention while the browser is in front. */
  frontTabId(): number | null {
    if (!this.win.isFocused() || this.win.isMinimized()) return null
    return this.activeId
  }

  /** The facts the recorder needs about one tab, read now rather than copied at creation. */
  traceTab(id: number): TracedTab | null {
    const record = this.tabs.get(id)
    if (record === undefined) return null
    return {
      id: record.id,
      url: record.suspendedUrl ?? record.url,
      title: record.title,
      private: record.private,
      agent: record.agent
    }
  }

  agentDriven(id: number): boolean {
    return this.tabs.get(id)?.agent === true
  }

  /**
   * Close every tab that browses in a profile, returning the user tabs' urls so they can open again in
   * Default. Used when a profile is deleted: a page cannot change session, so the only honest way to move
   * its space back to Default is to reopen its pages there.
   *
   * Agent tabs are closed too - a page signed in a profile that no longer exists must not keep working -
   * and are not returned, because nobody asked for them and their run is over.
   */
  detachProfile(profileId: string): { urls: string[]; activeIndex: number } {
    const affected = [...this.tabs.values()].filter((record) => record.profileId === profileId)
    if (affected.length === 0) return { urls: [], activeIndex: 0 }
    const users = affected.filter((record) => !record.agent)
    const urls = users
      .map((record) => record.suspendedUrl ?? record.url)
      .filter((url) => url !== '' && url !== 'about:blank' && !url.startsWith('aster://'))
    const at = users.findIndex((record) => record.id === this.activeId)
    this.replacingTabs = true
    try {
      for (const record of affected) this.closeTab(record.id)
    } finally {
      this.replacingTabs = false
    }
    return { urls, activeIndex: at < 0 ? 0 : Math.min(at, Math.max(0, urls.length - 1)) }
  }

  /** Replace the window's user tabs with these urls, opened in the profile now on screen (Default). */
  reopenUserTabs(urls: readonly string[], activeIndex: number): void {
    this.replacingTabs = true
    try {
      for (const record of [...this.tabs.values()]) {
        if (!record.agent && !record.private) this.closeTab(record.id)
      }
    } finally {
      this.replacingTabs = false
    }
    const last = Math.max(0, Math.min(activeIndex, urls.length - 1))
    if (urls.length === 0) {
      this.createTab({ active: true })
      return
    }
    urls.forEach((url, index) => this.createTab({ url, active: index === last }))
  }

  getTab(id?: number) {
    const target = id == null ? this.activeId : id
    return target == null ? null : this.tabs.get(target) ?? null
  }

  accessibleToAgent(id: number): boolean {
    const record = this.tabs.get(id)
    if (!record) return false
    return record.agent || id === this.activeId
  }

  /** The owner rule: own tabs, plus the active tab for the built-in agent or a granted external session. */
  accessibleToCaller(caller: string, id: number, grant?: ExternalGrant, externalActiveId?: number | null): boolean {
    const record = this.tabs.get(id)
    if (!record) return false
    const activeId = grant === undefined ? this.activeId : externalActiveId ?? null
    return accessFor(
      caller,
      {
        id: record.id,
        owner: record.owner,
        ...(record.openedBy === undefined ? {} : { openedBy: record.openedBy }),
        profileId: record.profileId,
        private: record.private,
        url: record.url
      },
      activeId,
      grant
    )
  }

  /** Whether this caller is the current owner of a tab (the remote write rule). */
  ownsTab(caller: string, id: number): boolean {
    return this.tabs.get(id)?.owner === caller
  }

  /** A remote session ended: only the tabs this caller owns change; other owners are untouched. */
  releaseOwner(caller: string): number {
    const live = new Set(this.liveOwners)
    live.delete(caller)
    this.liveOwners = live
    let changed = 0
    for (const record of this.tabs.values()) {
      if (record.owner !== caller) continue
      if (this.applyReconciled(record, releaseTabOwner(record.owner, record.openedBy, caller))) changed += 1
    }
    if (changed > 0) {
      this.refreshAgentOverlay()
      this.publish()
      this.scheduleSave()
    }
    return changed
  }

  /**
   * Reconcile restored ownership against the identities that exist in this process.
   *
   * This runs after `restore()` because the live chat list and agent pid come from the agent process.
   * It is deliberately not called with a guessed pid or a chat prefix: a false positive would keep an
   * orphan, and a false negative would take a live conversation's tab away. The pure decision is in
   * `tab-reconcile.ts`; this method only applies it to records and republishes what changed.
   */
  reconcileOwners(live: ReadonlySet<string>): number {
    this.liveOwners = new Set(live)
    let changed = 0
    for (const record of this.tabs.values()) {
      if (this.applyReconciled(record, reconcileTabOwner(record.owner, record.openedBy, live))) changed += 1
    }
    if (changed > 0) {
      this.refreshAgentOverlay()
      this.publish()
      this.scheduleSave()
    }
    return changed
  }

  /** Apply one pure reconciliation result to a record; returns whether it changed anything. */
  private applyReconciled(record: TabRecord, next: ReconciledOwner): boolean {
    if (!next.changed) return false
    record.owner = next.owner
    if (next.openedBy === undefined) {
      delete record.openedBy
      // `agentOwned` is the hand-back permission, not a cosmetic flag. Without a live opener,
      // offering hand-back would write a dead owner into a fresh tab.
      record.agentOwned = false
      if (next.owner === USER_TAB_OWNER) {
        record.agent = false
        record.group = 'Workspace'
        record.color = USER_TAB_COLOR
      }
    }
    if (next.orphan) {
      // An orphan is no longer an agent tab: make it a real user tab, not merely a tab whose owner
      // string changed. The agent flag controls the strip, overlay and context menu; leaving it true
      // would present a page the user can read as if it were still the agent's workspace.
      record.agent = false
      record.agentOwned = false
      record.group = 'Workspace'
      record.color = USER_TAB_COLOR
    }
    return true
  }

  /**
   * Hand an agent tab to the user: it leaves the agent group, so `navigate_tab` and
   * `close_tab` stop reaching it, and it comes to the front so the user can see it.
   * A tab the user already owns is returned unchanged — there is nothing to take over.
   */
  /**
   * One state per tab, held here and nowhere else.
   *
   * The rule the lane set is that the renderer never computes this: a holder derived in two places is two
   * answers, and the one the user sees would be whichever wrote last.
   */
  /**
   * The last tabs that were closed, newest first.
   *
   * Kept because `closeTab` is the only moment the url and title are still known - afterwards the view is
   * gone and the new-tab page has nothing to offer someone who closed the wrong tab. Capped, de-duplicated by
   * url, and not persisted: this is a convenience inside one run, and writing it to disk would make a
   * "recently closed" list that survives a restart and slowly fills with pages nobody remembers.
   */
  private readonly closedStack: Array<{
    url: string
    title: string
    closedAt: number
    private: boolean
    profileId: string
  }> = []

  private static readonly CLOSED_STACK_LIMIT = 12

  private readonly presence = new Map<number, AgentState>()
  private presenceSeq = 0

  /**
   * Applies one event to one tab and pushes the result.
   *
   * A refusal is returned rather than swallowed: `next()` says why in a code, and a caller that ignores the
   * return value is choosing to lose the information, which is at least a visible choice.
   */
  applyPresence(tabId: number, event: AgentEvent): PresenceResult {
    const current = this.presence.get(tabId) ?? 'idle'
    const result = next(current, event)
    if (!result.ok) return { ok: false, reason: result.code }
    if (result.state !== current) {
      this.presence.set(tabId, result.state)
      this.emitPresence()
      this.refreshAgentOverlay()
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
    for (const [tabId, state] of [...this.presence]) {
      if (!shouldSettleAfterStop(state)) continue
      if (this.applyPresence(tabId, SETTLE_EVENT_ON_STOP).ok) settled += 1
    }
    return settled
  }

  /** Set by index.ts: the manager decides the states, the shell decides where they go. */
  presenceSink: ((snapshot: { seq: number; tabs: Record<number, Presence> }) => void) | null = null

  /**
   * Set by index.ts: a page load while the skill recorder is open is one replayable `go` step.
   *
   * The manager owns the navigation event; the recorder owns what a step is. A sink keeps the two from knowing
   * each other's job, the same shape as `presenceSink` above.
   */
  recordingSink: ((url: string) => void) | null = null

  /**
   * Set by index.ts: whether the capture script should be installed into this window's pages.
   *
   * Kept as a flag here rather than a sink, because installing is not reporting: the manager has the
   * `webContents` and the isolated world, and the page half has no way to find itself. A recording that
   * is not open installs nothing, so a tab the person is merely reading costs no script.
   */
  private recordingCapture = false

  /**
   * Turn page-side capture on or off for this window.
   *
   * Turning it on installs into the pages that are already open, because the recording starts with the
   * page the person is looking at - waiting for the next navigation would lose that page's clicks.
   * Turning it off installs nothing and removes nothing: the script stops being told anything by main
   * (`index.ts` ignores steps with no recording open), and a page may navigate before the stop lands.
   */
  setRecordingCapture(on: boolean): void {
    this.recordingCapture = on
    if (!on) return
    for (const record of this.tabs.values()) this.installRecordingCapture(record)
  }

  /**
   * The capture script, into one page's isolated world.
   *
   * Private tabs are skipped for the same reason they are skipped by `recordingSink`: a skill written from
   * a private visit would carry that page into a file the skills folder keeps. Failures are swallowed - the
   * page may have navigated or crashed between the decision and the call, and a recording that keeps its
   * navigation steps is better than one that throws.
   */
  private installRecordingCapture(record: TabRecord, navigatedTo?: string): void {
    if (!this.recordingCapture || record.private) return
    // The url is passed in by the navigation handlers, which have just read it from the webContents. A
    // tab created with a url carries it in the record from the start, but a tab that navigated later may
    // still hold the old address here - and the first page of a session is exactly the one a recording
    // starts on.
    if (!/^https?:/i.test(navigatedTo ?? record.url)) return
    const contents = record.view.webContents
    if (contents.isDestroyed()) return
    void contents
      .executeJavaScriptInIsolatedWorld(RECORD_WORLD, [{ code: recordInstallScript() }])
      .catch(() => undefined)
  }

  /**
   * Set by index.ts: every navigation that can become a recorded visit.
   *
   * The manager owns the event (it has the `webContents` and the history); the
   * recorder owns what a visit is. A sink keeps the two from learning each
   * other's vocabulary, the same shape as `recordingSink`.
   */
  traceSink: ((event: ActivityTraceEvent) => void) | null = null

  /**
   * Set by index.ts: the unresponsive dialog as the shell should draw it, or null when it should go away.
   *
   * One state machine for the whole app, not one per tab: Chromium may report two tabs, and two dialogs stacked is
   * not a question a person can answer. `page-hang.ts` decides that a second tab takes the dialog over.
   */
  hangSink: ((dialog: { title: string; body: string; since: number } | null) => void) | null = null
  private hangState: HangState = initialHangState()
  private hangTimer: NodeJS.Timeout | null = null

  /** What the panel reads when it opens. The sequence number is what stops a stale answer overwriting a push. */
  presenceSnapshot(): { seq: number; tabs: Record<number, Presence> } {
    const tabs: Record<number, Presence> = {}
    // Every open tab, not just the ones an event has touched: the return type says each tab has a state, and a
    // map that omits the untouched ones makes the type a comfort rather than a contract. A tab nobody has
    // touched is idle, which is a fact about it, not a missing value.
    for (const id of this.tabs.keys()) tabs[id] = presenceOf(this.presence.get(id) ?? 'idle')
    return { seq: this.presenceSeq, tabs }
  }

  private emitPresence(): void {
    this.presenceSeq += 1
    this.presenceSink?.(this.presenceSnapshot())
  }

  /**
   * Feed one Chromium report into the one state machine, and publish when the answer changes.
   *
   * The grace period is a timer rather than a filter at publish time: `dialogDue` is a question about "now", and a
   * dialog that is only evaluated when an event arrives would never appear for a page that hangs and stays silent.
   */
  private noteHang(tabId: number, type: 'unresponsive' | 'responsive'): void {
    const at = Date.now()
    this.hangState = applyHangEvent(this.hangState, { type, tabId, at })
    this.clearHangTimer()
    if (this.hangState.phase !== 'hanging' || this.hangState.since === null) {
      this.publishHang()
      return
    }
    const delay = Math.max(0, this.hangState.since + HANG_GRACE_MS - at)
    this.hangTimer = setTimeout(() => {
      this.hangTimer = null
      if (dialogDue(this.hangState, Date.now())) this.publishHang()
    }, delay)
    this.hangTimer.unref()
  }

  /** The user's answer to the dialog: keep waiting, or end the page. */
  hangAction(op: 'wait' | 'stop'): HangActionResult {
    if (op === 'wait') {
      this.hangState = chooseWait(this.hangState)
      this.clearHangTimer()
      this.publishHang()
      return { stopped: false, reason: 'waiting' }
    }
    const result = chooseStop(this.hangState)
    // Closing the tab is the "end it" Chromium offered: the renderer is stuck, so asking it to stop loading is a
    // message it may never process. `closeTab` also clears this same state and republishes null.
    if (result.stopped) this.closeTab(result.tabId)
    return result
  }

  private clearHangTimer(): void {
    if (this.hangTimer !== null) {
      clearTimeout(this.hangTimer)
      this.hangTimer = null
    }
  }

  private publishHang(): void {
    this.hangSink?.(hangDialog(this.hangState))
  }

  takeOverTab(id: number): TabInfo {
    const record = this.tabs.get(id)
    if (!record) throw new Error('The requested tab has closed.')
    if (!record.agent) return this.info(record)
    record.agent = false
    record.owner = 'user'
    // The state machine is told what happened rather than repaired afterwards: `user:takeover` is the event
    // name the table uses, and a state written directly here would be a sixth state nothing else knows about.
    void this.applyPresence(id, 'user:takeover')
    record.group = 'Workspace'
    record.color = USER_TAB_COLOR
    this.activate(record.id)
    this.refreshAgentOverlay()
    this.publish()
    this.scheduleSave()
    return this.info(record)
  }

  /**
   * Give a tab back to the agent. Only a tab the agent opened may be handed back:
   * otherwise the agent could take over a tab the user opened, which is the boundary
   * this pair exists to protect, so the refusal is an error and not a silent success.
   */
  handBackTab(id: number): TabInfo {
    const record = this.tabs.get(id)
    if (!record) throw new Error('The requested tab has closed.')
    if (!record.agentOwned) {
      throw new Error('Only a tab the agent opened can be handed back to it.')
    }
    if (record.agent) return this.info(record)
    const origin = record.openedBy
    if (origin === undefined || !this.liveOwners.has(origin)) {
      throw new Error('The agent that opened this tab is no longer available; it cannot be handed back.')
    }
    record.agent = true
    record.owner = origin
    // The same table-driven sync as take-over, in the other direction: without this the tab's presence stays
    // `taken-over` after it belongs to the agent again, and the strip draws a mark for a state nobody is in.
    void this.applyPresence(id, 'user:release')
    record.group = 'Agent work'
    record.color = AGENT_TAB_COLOR
    this.refreshAgentOverlay()
    this.publish()
    this.scheduleSave()
    return this.info(record)
  }

  /**
   * A dock button. Kept below the ownership methods on purpose: the wiring test reads each method from
   * its own name to the next two-space brace, and a call above the definition would become its start.
   */
  private agentOverlayAction(action: 'stop' | 'takeover' | 'handback', tabId: number): void {
    try {
      if (action === 'stop') this.agentStopSource?.()
      else if (action === 'takeover') this.takeOverTab(tabId)
      else this.handBackTab(tabId)
    } catch {
      // The tab went away between the page drawing its button and the click arriving. There is nothing
      // to show: the next refresh removes the button.
    }
    this.refreshAgentOverlay()
  }

  navigate(id: number | undefined, input: string): TabInfo | null {
    const record = this.getTab(id)
    if (!record) return null
    const url = normalizeUrl(input)

    // The route table gets the last word before anything loads. Two answers it can give:
    // 'external' hands the url to the system browser and leaves this tab where it was, 'rewrite'
    // loads the replacement. With no rules the answer is 'leave' and nothing below changes - which
    // is the property `link-routes` asserts, and the reason this hook is safe to add to every
    // navigation rather than to a corner of the app.
    let target = url
    const route = this.routeFor(url)
    if (route.action === 'external') {
      void shell.openExternal(url).catch(() => undefined)
      return this.info(record)
    }
    if (route.action === 'rewrite') target = route.url

    // A shell page is a page of ours, not a document: asking for it by address either goes to the tab that
    // already shows it - one page, one home - or turns this tab into it.
    const page = shellPageOf(target)
    if (page !== null) return this.showShellPage(record, page)

    record.loading = true
    record.crashed = false
    void record.view.webContents.loadURL(target).catch(() => undefined)
    this.publish()
    return this.info(record)
  }

  /**
   * Turn a tab into a shell page, or bring it there if it already is one.
   *
   * The tab keeps its place in the strip, its group and its address; only what draws it changes. A second
   * request for the same page activates the tab that has it rather than making a duplicate - two skills
   * pages would be two live copies of one folder, each with its own reload button.
   */
  private showShellPage(record: TabRecord, page: ShellPage): TabInfo {
    const existing = [...this.tabs.values()].find((tab) => tab.id !== record.id && tab.shellPage === page)
    if (existing !== undefined) {
      this.activate(existing.id)
      return this.info(existing)
    }
    record.shellPage = page
    record.url = shellPageUrl(page)
    record.displayUrl = record.url
    record.title = ''
    record.loading = false
    record.crashed = false
    // The view is about to be hidden, so its history is not a place the person can go back to; saying it
    // can would leave the back button live over a page it cannot return from.
    record.canGoBack = false
    record.canGoForward = false
    record.suspendedUrl = null
    if (!record.view.webContents.isDestroyed()) {
      void record.view.webContents.loadURL('about:blank').catch(() => undefined)
    }
    if (this.activeId === record.id) {
      this.win.contentView.removeChildView(record.view)
      this.win.webContents.focus()
    }
    this.publish()
    this.scheduleSave()
    return this.info(record)
  }

  goBack(id?: number): void {
    const record = this.getTab(id)
    // A shell page has no history: its view is an unloaded document, and stepping it would move a page
    // nobody can see while the shell keeps drawing the one in front.
    if (record?.shellPage != null) return
    if (record?.view.webContents.navigationHistory.canGoBack()) {
      record.view.webContents.navigationHistory.goBack()
    }
  }

  goForward(id?: number): void {
    const record = this.getTab(id)
    if (record?.shellPage != null) return
    if (record?.view.webContents.navigationHistory.canGoForward()) {
      record.view.webContents.navigationHistory.goForward()
    }
  }

  reload(id?: number): void {
    const record = this.getTab(id)
    // Reloading a shell page is the renderer's own re-read (its panel asks for the list again); reloading
    // the blank document behind it would do nothing and look like a dead button.
    if (record?.shellPage != null) return
    if (record && !record.view.webContents.isDestroyed()) record.view.webContents.reload()
  }

  stop(id?: number): void {
    const record = this.getTab(id)
    if (record && !record.view.webContents.isDestroyed()) record.view.webContents.stop()
  }

  /** Injected rather than imported: the store owns a file, and the manager owns a window. */
  setZoomStore(store: { levelFor: (url: string) => number; setLevel: (url: string, factor: number) => number }): void {
    this.zoomStore = store
  }

  /** Injected for the same reason the zoom store is: this class owns a window, not a settings file. */
  setBehaviourSource(source: () => BehaviourSettings): void {
    this.behaviourSource = source
  }

  /**
   * What the route table says about a url, compiled on demand.
   *
   * Compiled per navigation rather than cached: the table is a handful of rules, a regex build is
   * microseconds, and a cache would need invalidating every time the settings change - which is the
   * bug this would otherwise ship.
   */
  routeFor(url: string): ReturnType<typeof resolveRoute> {
    const rules = this.behaviourSource?.().routes ?? []
    return resolveRoute(url, compileRoutes(rules))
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
  /**
   * Ask every page whether it holds unsent input, and remember the answer per tab.
   *
   * This is the one sleep condition the main process cannot see: it lives in the DOM. Asking on a timer
   * rather than listening means a field the page itself cleared is noticed too - the alternative is a
   * tab pinned open forever by a chat box the page already emptied.
   */
  async refreshInputHolding(): Promise<void> {
    for (const record of this.tabs.values()) {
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

  suspendIdleTabs(now: number = Date.now()): number[] {
    const minutes = this.behaviourSource?.().cleanAfterMinutes ?? 0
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
    if (suspended.length > 0) this.publish()
    return suspended
  }

  /** The tabs in the order `pickForSweep` wants them: most recently used first, so rank is the index. */
  private orderedForSweep(): TabRecord[] {
    return [...this.tabs.values()].sort((left, right) => right.lastActiveAt - left.lastActiveAt)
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
      active: record.id === this.activeId,
      pinned: record.pinned,
      agent: record.agent,
      agentNeeds: record.agent || this.splitId === record.id,
      playing: alive ? wc.isCurrentlyAudible() : false,
      muted: record.muted,
      capturing: alive ? wc.isBeingCaptured() : false,
      asking: false,
      holdsInput: this.inputHolding.has(record.id),
      lastActiveAt: record.lastActiveAt,
      rank
    }
  }
  /**
   * Mute or unmute one tab.
   *
   * Electron remembers the setting on the webContents, but the tab strip has to be told separately:
   * the audio state never reaches the renderer, so a menu item that only called setAudioMuted would
   * work and look like nothing happened.
   */
  setMuted(id: number, muted: boolean): TabInfo | null {
    const record = this.tabs.get(id)
    if (!record) return null
    record.muted = muted
    record.view.webContents.setAudioMuted(muted)
    this.publish()
    return this.info(record)
  }

  setContentBounds(bounds: Rect): void {
    this.contentBounds = bounds
    const active = this.activeId == null ? null : this.tabs.get(this.activeId)
    if (active) this.applyBounds(active.view)
    const area = this.pageAreaFor(this.quickLookParentId)
    if (area !== null) this.quickLook?.relayout(area)
    this.relayoutSelectionCard()
    this.linkStatus.relayout()
    this.refreshAgentOverlay()
  }

  async readTab(id?: number, maxChars = 24_000): Promise<TabReadResult> {
    const record = this.getTab(id)
    if (!record || !this.accessibleToAgent(record.id)) {
      throw new Error('The agent may read only its active tab or its own agent tabs.')
    }
    const wc = record.view.webContents
    if (wc.isDestroyed()) throw new Error('The requested tab has closed.')
    const result = await wc.executeJavaScript(
      `(() => {
        const candidates = ['article', 'main', '[role="main"]'];
        let root = document.body;
        for (const selector of candidates) {
          const found = document.querySelector(selector);
          if (found && (found.innerText || '').trim().length > root.innerText.trim().length * 0.25) {
            root = found; break;
          }
        }
        return {
          title: document.title || '',
          url: location.href,
          text: (root?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim()
        };
      })()`,
      false
    ) as { title: string; url: string; text: string }
    const text = result.text.slice(0, maxChars)
    return {
      tabId: record.id,
      title: result.title || record.title,
      url: result.url || record.url,
      text,
      truncated: result.text.length > maxChars
    }
  }

  async screenshotTab(id?: number): Promise<TabScreenshotResult> {
    const record = this.getTab(id)
    if (!record || !this.accessibleToAgent(record.id)) {
      throw new Error('The agent may capture only its active tab or its own agent tabs.')
    }
    const image = await record.view.webContents.capturePage()
    const dataUrl = image.toDataURL()
    // The size travels with the capture: `screenshot-policy` has a pixel limit, and that rule read 0x0 for
    // every capture because this object never carried the dimensions - so it was correct and could never
    // fire. An input defect, which is why the module's tests stayed green.
    const size = image.getSize()
    return { tabId: record.id, title: record.title, url: record.url, dataUrl, width: size.width, height: size.height }
  }

  /**
   * A small picture of a tab, for the preview that appears when the mouse rests on it.
   *
   * Scaled down here rather than in the renderer: a full-window capture is several megabytes of
   * base64 crossing the bridge per hover, and the preview is 320 pixels wide. Capturing a hidden tab
   * is allowed on purpose - the whole point of a preview is to show a tab you cannot see.
   */
  /**
   * Translate the page's current selection, and open the result as its own tab.
   *
   * The text never crosses the bridge: it is read here, sent to the provider from here, and the
   * answer is rendered as a page the user can keep, copy or close. A panel would have been the
   * obvious shape and the wrong one - it would sit under the native view like every other overlay.
   */
  /**
   * Open the current tab's article in reading mode.
   *
   * The extraction script runs in the page (isolated world, so a page that redefines `document`
   * cannot reach it), the answer is validated here, and the result becomes its own tab. A page with
   * no article gets a sentence rather than an empty reader.
   */
  async openReader(id?: number): Promise<boolean> {
    const record = id === undefined ? (this.activeId === null ? undefined : this.tabs.get(this.activeId)) : this.tabs.get(id)
    if (record === undefined) return false
    const wc = record.view.webContents
    if (wc.isDestroyed()) return false
    const url = wc.getURL()

    let raw: unknown = null
    try {
      raw = await wc.executeJavaScript(EXTRACT_SCRIPT, true)
    } catch (error) {
      raw = null
    }

    const outcome = readable(raw)
    if (!outcome.ok) {
      this.createTab({ url: `aster://reader?state=empty&reason=${encodeURIComponent(outcome.reason)}` })
      return true
    }
    const key = this.readerKey += 1
    this.readerResults.set(key, { ...outcome.value, url })
    // Bounded: reading mode is a comparison tool, not a library. Twenty is more than a person reads
    // side by side, and the map is only here so the text does not have to fit in a url.
    while (this.readerResults.size > 20) {
      const oldest = this.readerResults.keys().next().value
      if (oldest === undefined) break
      this.readerResults.delete(oldest)
    }
    this.createTab({ url: `aster://reader?id=${key}` })
    return true
  }

  /** The article behind `aster://reader?id=N`, or undefined once it has been evicted. */
  readerArticle(id: number): ReaderResult | undefined {
    return this.readerResults.get(id)
  }

  /** Where in-page translation gets its model and site rules. Null in a manager built by a test. */
  setTranslateHost(host: PageTranslateHost | null): void {
    this.translateHost = host
  }

  private recordFor(id?: number): TabRecord | undefined {
    return id === undefined ? (this.activeId === null ? undefined : this.tabs.get(this.activeId)) : this.tabs.get(id)
  }

  /** The http(s) frames a page has now: main first, then its descendants, in document order. */
  private httpFrames(wc: WebContents): WebFrameMain[] {
    const frames: WebFrameMain[] = []
    const walk = (frame: WebFrameMain | null): void => {
      if (frame === null) return
      try {
        if (frame.isDestroyed()) return
        if (isTranslatablePage(frame.url)) frames.push(frame)
        for (const child of frame.frames) walk(child)
      } catch {
        // A frame detached while it was being read is not a page to translate.
      }
    }
    try {
      walk(wc.mainFrame)
    } catch {
      // A destroyed webContents has no main frame; the caller already checked, but a page can close
      // between the check and this line.
    }
    return frames
  }

  private async pageOverlay(
    wc: WebContents,
    text: string,
    tone: 'progress' | 'done' | 'error',
    autoHideMs = 0
  ): Promise<void> {
    if (wc.isDestroyed()) return
    await wc.executeJavaScript(overlayScript(text, tone, autoHideMs), false).catch(() => undefined)
  }

  private translationAlive(record: TabRecord, run: number): boolean {
    return this.translateRuns.get(record.id) === run && !record.view.webContents.isDestroyed()
  }

  /**
   * Translate the tab's page in place: collect block text from every http(s) frame, send it in
   * batches, write each block's answer back into the text nodes it came from, and leave a block in
   * its original language when its own answer failed.
   *
   * `byUser` is the difference between "this site should be translated from now on" and "a rule said
   * to". A manual translation records the site; an automatic one refuses before touching the page
   * when the site is not on that list, so a navigation can never spend a model call on a site nobody
   * asked about.
   */
  async translatePage(id?: number, byUser = true): Promise<boolean> {
    const record = this.recordFor(id)
    if (record === undefined) return false
    const wc = record.view.webContents
    if (wc.isDestroyed()) return false
    if (!isTranslatablePage(wc.getURL())) return false
    const host = this.translateHost
    if (host === null) return false
    const labels = pageTranslateLabels(host.language())
    if (!host.ready()) {
      await this.pageOverlay(wc, labels.noProvider, 'error', 4000)
      return false
    }
    if (this.translateBusy.has(record.id)) return true
    const site = siteOfUrl(wc.getURL())
    const sites = host.sites()
    if (!byUser && (site === null || siteMatches(site, sites.never) || !siteMatches(site, sites.auto))) {
      return false
    }

    this.translateBusy.add(record.id)
    const run = (this.translateRuns.get(record.id) ?? 0) + 1
    this.translateRuns.set(record.id, run)
    const into = host.target()
    try {
      const frames = this.httpFrames(wc)
      const collected: Array<{ frame: WebFrameMain; page: CollectedPage }> = []
      for (const frame of frames) {
        let raw: unknown = null
        try {
          raw = await frame.executeJavaScript(collectScript(), false)
        } catch {
          raw = null
        }
        const page = collectedPage(raw)
        if (page !== null) collected.push({ frame, page })
      }
      if (!this.translationAlive(record, run)) return true
      if (collected.length === 0) {
        await this.pageOverlay(wc, labels.nothing, 'done', 2500)
        return true
      }

      const main = collected.find((entry) => entry.frame === wc.mainFrame) ?? collected[0]
      const language = main === undefined ? 'other' : detectDocumentLanguage(main.page.sample, main.page.lang)
      if (languageIsTarget(language, into)) {
        await this.pageOverlay(wc, labels.already, 'done', 2500)
        return true
      }

      interface RunBlock {
        readonly source: string
        readonly frameIndex: number
        readonly block: RawBlock
      }
      const blocks: RunBlock[] = []
      let skipped = 0
      collected.forEach((entry, frameIndex) => {
        for (const block of entry.page.blocks) {
          const built = buildBlockSource(block.items)
          // A block of images only has no text to send; an oversized one is a document, not a
          // paragraph, and cutting it would be the only translation worse than none.
          if (built.textCount === 0 || built.source.trim() === '') continue
          if (built.source.length > MAX_BLOCK_CHARS) {
            skipped += 1
            continue
          }
          blocks.push({ source: built.source, frameIndex, block })
        }
      })
      const total = blocks.length + skipped
      if (blocks.length === 0) {
        await this.pageOverlay(wc, skipped === 0 ? labels.nothing : labels.doneFailed(skipped, total), skipped === 0 ? 'done' : 'error', 3000)
        return true
      }

      if (byUser && site !== null) {
        const current = host.sites()
        if (!siteMatches(site, current.auto) || siteMatches(site, current.never)) {
          host.setSites({
            auto: [...current.auto, site],
            never: current.never.filter((entry) => !siteMatches(site, [entry]))
          })
        }
      }

      await this.pageOverlay(wc, labels.working(skipped, total), 'progress')
      const perFrame = new Map<number, FrameWriteback[]>()
      let done = skipped
      let failed = skipped
      for (const batch of batchBlocks(blocks.map((block, index) => ({ id: String(index), source: block.source })))) {
        if (!this.translationAlive(record, run)) return true
        let answers: readonly (string | null)[] = []
        try {
          answers = await host.translate(
            batch.map((entry) => entry.source),
            into
          )
        } catch {
          answers = []
        }
        batch.forEach((entry, index) => {
          const block = blocks[Number(entry.id)]
          if (block === undefined) {
            failed += 1
            return
          }
          const answer = answers[index] ?? null
          if (answer === null) {
            failed += 1
            return
          }
          const plan = writebackPlan(block.block.items, answer)
          if (plan === null) {
            failed += 1
            return
          }
          if (!plan.complete) failed += 1
          const list = perFrame.get(block.frameIndex) ?? []
          list.push({ root: block.block.root, texts: plan.replacements })
          perFrame.set(block.frameIndex, list)
        })
        done += batch.length
        await this.pageOverlay(wc, labels.working(Math.min(done, total), total), 'progress')
      }
      if (!this.translationAlive(record, run)) return true

      for (const [frameIndex, entries] of perFrame) {
        const frame = collected[frameIndex]?.frame
        if (frame === undefined) continue
        try {
          if (!frame.isDestroyed()) await frame.executeJavaScript(applyWritebackScript(entries), false)
        } catch {
          // The frame navigated between collection and writeback. Its blocks stay original by the
          // time the new document is there anyway.
        }
      }
      const failureText = failed === 0 ? labels.done() : labels.doneFailed(failed, Math.max(total, failed))
      await this.pageOverlay(wc, failureText, failed === 0 ? 'done' : 'error', 3500)
      return true
    } finally {
      this.translateBusy.delete(record.id)
    }
  }

  /** Back to the page's own text. Bumping the run stops a batch loop still waiting on the model. */
  async showOriginal(id?: number): Promise<boolean> {
    const record = this.recordFor(id)
    if (record === undefined) return false
    const wc = record.view.webContents
    if (wc.isDestroyed()) return false
    this.translateRuns.set(record.id, (this.translateRuns.get(record.id) ?? 0) + 1)
    this.translateBusy.delete(record.id)
    for (const frame of this.httpFrames(wc)) {
      try {
        if (!frame.isDestroyed()) await frame.executeJavaScript(restoreScript(), false)
      } catch {
        // A frame that is gone has nothing to restore.
      }
    }
    if (!wc.isDestroyed()) await wc.executeJavaScript(hideOverlayScript(), false).catch(() => undefined)
    return true
  }

  /**
   * The site switch: on means "translate this site's pages automatically", off means "never without
   * asking". Turning it off also puts the current page back, because a switch that leaves the screen
   * unchanged reads as broken.
   */
  async toggleSiteTranslation(id?: number): Promise<boolean> {
    const record = this.recordFor(id)
    if (record === undefined) return false
    const host = this.translateHost
    const site = siteOfUrl(record.view.webContents.getURL())
    if (host === null || site === null) return false
    const sites = host.sites()
    const blocked = siteMatches(site, sites.never)
    host.setSites({
      auto: blocked
        ? normalizeSiteList([...sites.auto, site])
        : sites.auto.filter((entry) => !siteMatches(site, [entry])),
      never: blocked
        ? sites.never.filter((entry) => !siteMatches(site, [entry]))
        : normalizeSiteList([...sites.never, site])
    })
    if (!blocked) await this.showOriginal(record.id)
    return true
  }

  /** A page finished loading on a site that was translated by hand before: translate it again. */
  private maybeAutoTranslate(record: TabRecord): void {
    if (record.private) return
    const host = this.translateHost
    if (host === null || !host.ready()) return
    const url = record.view.webContents.getURL()
    if (!isTranslatablePage(url)) return
    const site = siteOfUrl(url)
    if (site === null) return
    const sites = host.sites()
    if (siteMatches(site, sites.never) || !siteMatches(site, sites.auto)) return
    void this.translatePage(record.id, false)
  }

  async translateSelection(record: TabRecord): Promise<void> {
    const wc = record.view.webContents
    if (wc.isDestroyed()) return
    // The same scope as the whole page: a selection in a generated page is text that is already ours,
    // and reading it would only produce an error to log. The command does nothing, quietly.
    if (!isTranslatablePage(wc.getURL())) return
    let text = ''
    try {
      text = (await wc.executeJavaScript('window.getSelection() ? window.getSelection().toString() : ""')) as string
    } catch {
      text = ''
    }
    this.openSelectionTranslation(text)
  }

  /**
   * The tab the selection bar's "translate" button opens.
   *
   * The bar already carries the text it was drawn over, so this does not read the page again: a click
   * on the bar can clear the selection before the message reaches main, and re-reading would then
   * translate nothing or the wrong thing. The caller owns the scope check (a real https page).
   */
  openSelectionTranslation(text: string): void {
    const problem = selectionProblem(text)
    if (problem !== null) {
      this.createTab({ url: `aster://translate?state=empty&reason=${encodeURIComponent(problem)}` })
      return
    }
    this.createTab({ url: `aster://translate?state=pending&text=${encodeURIComponent(text.trim())}` })
  }

  /** Stop the highlight, and say which flavour: clearing leaves the selection on the match. */
  stopFindInPage(action: 'clearSelection' | 'keepSelection' | 'activateSelection'): void {
    const active = this.activeId === null ? undefined : this.tabs.get(this.activeId)
    const wc = active?.view.webContents
    if (wc === undefined || wc.isDestroyed()) return
    wc.stopFindInPage(action)
  }

  /** The webContents a find request should run on, or null when no page is showing. */
  activeWebContents(): Electron.WebContents | null {
    const active = this.activeId === null ? undefined : this.tabs.get(this.activeId)
    const wc = active?.view.webContents
    return wc === undefined || wc.isDestroyed() ? null : wc
  }

  async peekCapture(id: number): Promise<{ tabId: number; dataUrl: string } | null> {
    const record = this.tabs.get(id)
    if (!record || record.view.webContents.isDestroyed()) return null
    try {
      const image = await record.view.webContents.capturePage()
      const size = image.getSize()
      if (size.width === 0 || size.height === 0) return null
      const scaled = image.resize({ width: Math.min(320, size.width), quality: 'good' })
      return { tabId: id, dataUrl: scaled.toDataURL() }
    } catch {
      // A tab that is mid-navigation can refuse to be captured. No preview is a fine answer.
      return null
    }
  }

  async openAgentTab(url: string, group = 'Agent work', profileId?: string, owner = ownerForAgent(process.pid)): Promise<TabInfo> {
    // Unreachable through today's router, kept as an invariant: a private manager must never be asked to
    // open an agent tab, because no router lookup walks private windows and the tab could not be closed.
    const refusal = openTabRefusal({ privateMode: this.defaultPrivate })
    if (refusal !== null) throw new Error(refusal)
    const decision = decideOpenAgentTab(
      owner,
      [...this.tabs.values()],
      this.agentTabLimit,
      TOTAL_AGENT_TAB_LIMIT
    )
    if (decision === 'owner-limit') {
      throw new Error(
        `${this.agentTabLimit} tabs are already open for this task. Reuse one with navigate_tab, or close finished tabs before opening another.`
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
    const warm = this.networkLog !== null && /^https?:/i.test(url)
    const first = warm ? 'about:blank' : url
    const profile = profileId ?? this.currentProfileId()
    const created = this.createTab({ url: first, active: false, agent: true, group, owner }, profile)
    // A tab opened in this process makes its caller live immediately; hand-back must not wait for
    // the next chat-list reconciliation to learn about a brand-new conversation.
    this.liveOwners = new Set([...this.liveOwners, owner])
    const record = this.tabs.get(created.id)
    if (!warm || record === undefined) return created
    const contents = record.view.webContents
    // A capture that cannot be started must not cost the caller its tab: `warm` never throws and is
    // bounded (3 s), the page opens either way, and `list_requests` reports `available: false` with the
    // reason when it is asked.
    await this.networkLog?.warm(created.id, contents)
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
        record.crashed = true
        record.loading = false
        this.publish()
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
    return this.info(record)
  }

  async navigateAgentTab(id: number, url: string): Promise<TabInfo> {
    const record = this.tabs.get(id)
    if (!record?.agent) throw new Error('navigate_tab can only move an Aster agent tab.')
    return this.navigate(id, url) ?? (() => { throw new Error('The requested agent tab has closed.') })()
  }

  async closeAgentTab(id: number): Promise<{ closed: boolean }> {
    const record = this.tabs.get(id)
    if (!record) return { closed: false }
    if (!record.agent) throw new Error('The agent may close only tabs that it opened.')
    this.closeTab(id)
    return { closed: true }
  }

  async confirmAction(request: ConfirmActionRequest): Promise<ConfirmActionResult> {
    const candidate = request.tabId == null
      ? this.getTab(undefined)
      : this.tabs.get(request.tabId)
    // The URL is the action's page. A different site means the candidate (often the active tab) is the
    // wrong thing to bind: prefer a reachable tab on that site, and otherwise show no site and issue no token.
    // `record` is deliberately the one source for both the card's site and the approval token; splitting
    // those two into separate lookups is how the card starts naming one page while the token binds another.
    const reachable = [...this.tabs.values()].filter((tab) => this.accessibleToAgent(tab.id))
    const record = chooseConfirmTab<TabRecord>(candidate ?? null, reachable, request.url)
    const place = placeConfirmCard(record, request.url)
    const targetUrl = place.targetUrl
    const site = place.site
    const web = site !== ''
    const permissionStore = this.permissionStoreFor(record?.profileId ?? null)
    const media = request.media
    const rememberable = media === undefined
      ? Boolean(site && permissionStore && REMEMBERABLE_ACTIONS.includes(request.action))
      : media.rememberable
    const remembered = media === undefined && web && site && permissionStore
      ? permissionStore.isRemembered(site, request.action)
      : false
    if (remembered) return { allowed: true, remembered: true, ...approvalFor(record?.id, request) }

    const id = randomUUID()
    const { promise, resolve } = Promise.withResolvers<ConfirmActionResult>()
    this.permissions.set(id, resolve)
    this.permissionTimers.set(id, setTimeout(() => this.resolvePermission(id, { allowed: false }), 10 * 60_000))
    const card: PermissionCard = {
      id,
      action: request.action,
      summary: request.summary,
      ...(site ? { site } : {}),
      ...(record ? { tabId: record.id } : {}),
      ...(record ? { tabTitle: record.title } : {}),
      ...(targetUrl ? { url: targetUrl } : {}),
      ...(request.detail ? { detail: request.detail.slice(0, 3_000) } : {}),
      ...(request.recipient ? { recipient: request.recipient } : {}),
      ...(request.message ? { message: request.message.slice(0, 6_000) } : {}),
      ...(request.amount ? { amount: request.amount } : {}),
      ...(request.merchant ? { merchant: request.merchant } : {}),
      ...(request.item ? { item: request.item } : {}),
      ...(request.details && request.details.length > 0 ? { details: request.details.slice(0, 12) } : {}),
      ...(media !== undefined ? { command: media.command.slice(0, 3_000) } : {}),
      rememberable,
      destructive: HIGH_RISK_ACTIONS.includes(request.action),
      createdAt: Date.now()
    }
    this.activeCards.set(id, card)
    this.onPermission?.(card)
    return promise.finally(() => {
      clearTimeout(this.permissionTimers.get(id))
      this.permissionTimers.delete(id)
    }).then((result) =>
      // Issued here, at the one point that knows the person said yes, and only on the allowed path:
      // handing out a token before the answer would approve clicks the person refused.
      result.allowed ? { ...result, ...approvalFor(record?.id, request) } : result
    )
  }

  respondPermission(id: string, allowed: boolean, remember = false): boolean {
    const card = this.activeCards.get(id)
    if (!card) return false
    const permissionStore = this.permissionStoreFor(
      card.tabId === undefined ? null : this.tabs.get(card.tabId)?.profileId ?? null
    )
    if (allowed && remember && card.rememberable && permissionStore && card.site) {
      permissionStore.remember(card.site, card.action)
    }
    this.resolvePermission(id, {
      allowed,
      ...(allowed && remember && card.rememberable ? { remembered: true } : {})
    })
    return true
  }

  forgetPermission(origin: string, action: ConfirmActionRequest['action']): void {
    this.permissionStoreFor(null)?.forget(origin, action)
  }

  listPermissions() {
    return this.permissionStoreFor(null)?.list() ?? []
  }

  close(): void {
    this.saveNow()
    this.linkStatus.destroy()
    this.agentOverlay?.destroy()
    for (const id of [...this.activeCards.keys()]) this.resolvePermission(id, { allowed: false })
    for (const tab of this.tabs.values()) {
      this.win.contentView.removeChildView(tab.view)
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
    }
    this.tabs.clear()
  }

  sessionState(): SessionSnapshot {
    // Agent tabs are saved with their current owner and opener: a tab the agent opened must come back
    // owned by that conversation, including after a user has taken it over and handed it back.
    // The new-tab test is a pattern, not string equality: Chromium resolves `aster://newtab` to the
    // stored form `aster://newtab/`, so an equality check against the constant never filtered one.
    // A pinned or grouped new-tab page is kept: somebody put it in the fixed strip or a group, and
    // dropping it on restart would silently undo that. Unpinned, ungrouped blank pages are still skipped.
    // Private tabs are not saved. A session file that lists the pages somebody opened privately is the
    // one place where "private" would be a lie that survives a restart.
    const records = [...this.tabs.values()].filter((tab) => !tab.private && (!isNewTabUrl(tab.url) || tab.pinned || tab.groupId !== ''))
    const activeIndex = Math.max(0, records.findIndex((tab) => tab.id === this.activeId))
    return {
      // A suspended tab is saved at the address it will come back to, not at the about:blank it is
      // sitting on.
      tabs: records.map((tab) => ({
        url: tab.suspendedUrl ?? tab.url,
        agent: tab.agent,
        owner: tab.owner,
        ...(tab.openedBy === undefined ? {} : { openedBy: tab.openedBy }),
        group: tab.group,
        pinned: tab.pinned,
        groupId: tab.groupId
      })),
      groups: this.listGroups(),
      activeIndex
    }
  }

  private bindTab(record: TabRecord): void {
    const wc = record.view.webContents
    // An instrument, kept because a real 42-minute window reported 11 did-stop-loading listeners on one
    // WebContents while a controlled test measured a baseline of 3 and no growth over tab churn. Three is
    // one binding of this method (refresh + auto-translate) plus one listener a dependency adds. Nothing in
    // a normal open/close cycle binds twice, so the number that grew is still unexplained - and this line is
    // what will name the path the next time it happens, instead of leaving another "11 listeners" in a log.
    const already = wc.listenerCount('did-stop-loading')
    if (already > 0) {
      console.warn(`[tabs] tab ${record.id} is being bound onto a page with ${already} did-stop-loading listeners`)
    }
    // A popup may only be opened in answer to the person. Chromium's own gesture flag is not visible
    // here, so the page's input is timed instead; see `hasRecentInput` for the window and why.
    wc.on('input-event', (_event, input) => {
      if (/^(mouseDown|keyDown|rawKeyDown|touchStart|gestureTap)$/.test(input.type ?? '')) {
        this.lastInputAt.set(wc, Date.now())
      }
    })
    this.linkStatus.watch(wc)
    this.traceSink?.({
      kind: 'opened',
      tabId: record.id,
      url: record.url,
      title: record.title,
      private: record.private,
      agent: record.agent
    })
    wc.once('destroyed', () => this.traceSink?.({ kind: 'closed', tabId: record.id }))

    const refresh = () => {
      if (wc.isDestroyed()) return
      // A shell page's view is never loaded, so anything it reports is about:blank. Its title and address
      // are ours (`aster://skills`), and letting a blank document overwrite them would put an empty tab in
      // the strip and `about:blank` in the session file.
      if (record.shellPage !== null) return
      const raw = wc.getTitle() || (isNewTabUrl(record.url) ? 'New tab' : record.url)
      // The site's own title is what the tab strip is for; tidying it is opt-in, because it edits
      // text the user did not write.
      record.title = this.behaviourSource?.().tidyTabTitles === true ? tidyTitle(raw) : raw
      this.traceSink?.({ kind: 'title', tabId: record.id, title: record.title })
      this.mediaTitleSink?.(record.id, record.title)
      // A suspended tab has been navigated to about:blank on purpose; taking that as its address would
      // write a blank page into the session file and restore a blank tab next launch.
      if (record.suspendedUrl === null) {
        const actual = wc.getURL()
        if (actual.startsWith('aster://error')) {
          // The generated page carries the address that failed, and that address - not the page's own
          // url - is what the bar and the session file must keep. A failed navigation is a failed
          // attempt to reach somewhere, and saving `aster://error?...` would restore the failure.
          const failed = new URL(actual).searchParams.get('url') ?? ''
          record.url = failed === '' ? actual : failed
          record.displayUrl = record.url
        } else {
          record.url = actual || record.url
          record.displayUrl = record.url
        }
      }
      record.loading = wc.isLoading()
      const history = wc.navigationHistory
      record.canGoBack = history.canGoBack()
      record.canGoForward = history.canGoForward()
      this.publish()
      if (!record.loading) this.scheduleSave()
    }

    wc.on('page-title-updated', refresh)
    wc.on('did-start-loading', refresh)
    wc.on('did-stop-loading', refresh)
    // After a document has settled: a site the person translated by hand before is translated again.
    // The language check lives in `translatePage`, so an English site in an English window costs one
    // injected collection and no model call.
    wc.on('did-stop-loading', () => {
      if (!wc.isLoading() && !wc.isDestroyed()) this.maybeAutoTranslate(record)
    })
    // The third leg of the identity: `window.chrome.app`. The session can set the UA and the header,
    // but this object lives in the page's own world and Electron ships it empty - which is precisely
    // what a sign-in page reads as "this is an embedded browser". Injected on every navigation,
    // because a new document has a new window.
    // Twice, on purpose. `did-navigate` is early enough for `window.chrome.app` (the page's own scripts can
    // depend on it existing) but too early for `navigator.userAgentData`, which is not there yet - a probe
    // against a live window measured exactly that: `chrome.app` present, brands still saying "Chromium".
    // `dom-ready` is the earliest point where the navigator is populated, and the script is written to run
    // twice without changing its own answer, so the second call is free.
    // Nothing to inject when the engine already is Chrome: `window.chrome` and the brand list come from the
    // binary there, and a script that overwrote them would be a second, weaker source for the same fact.
    const injectIdentity = (): void => {
      if (presentsAsChrome(wc.getUserAgent())) return
      void wc.executeJavaScript(identitySource(), true).catch(() => undefined)
    }
    wc.on('did-navigate', injectIdentity)
    wc.on('dom-ready', injectIdentity)
    // The bar goes in once the document is there, on every load: a tab that navigates loses the injected
    // script with the document it belonged to. `dom-ready` rather than `did-finish-load` because a page
    // whose images never finish loading is still a page people select text on.
    const pageView = new AgentPageView(wc)
    this.pageViews.set(record.id, pageView)
    wc.on('dom-ready', () => {
      pageView.install()
      if (this.cursorTabId === record.id) this.cursorTabId = null
      this.refreshAgentOverlay()
    })
    watchAgentPointer(wc, {
      // Its own tabs, and tabs an outside agent opened: the same pointer, whoever sends the input.
      active: () => record.agent || record.agentOwned,
      pointer: (at, press) => this.noteAgentPoint(record.id, at, press)
    })
    wc.on('input-event', (_event, input) => {
      // Only the arrow itself, or a deliberate press, puts it away: a pointer crossing the page must
      // not make the agent's cursor flicker.
      if (input.type === 'mouseDown') {
        this.dismissCursor()
        return
      }
      if (Date.now() - this.lastAgentPointAt < 250) return
      const at = this.cursorPoints.get(record.id)
      const x = (input as { x?: unknown }).x
      const y = (input as { y?: unknown }).y
      if (at === undefined || typeof x !== 'number' || typeof y !== 'number') return
      // The agent's own injected move arrives as an input event too. The point it just set is the fact
      // that tells the two apart; a user's pointer landing elsewhere is the one that dismisses.
      if (Math.hypot(at.x - x, at.y - y) < 2) return
      if (pointerOnCursor(at, { x, y })) this.dismissCursor()
    })
    wc.once('destroyed', () => {
      pageView.destroy()
      this.pageViews.delete(record.id)
      this.cursorPoints.delete(record.id)
      if (this.edgeTabId === record.id) this.edgeTabId = null
      if (this.cursorTabId === record.id) this.cursorTabId = null
    })
    wc.on('dom-ready', () => {
      this.installSelectionBar(record.id)
      this.traceSink?.({ kind: 'dom-ready', tabId: record.id })
    })
    // The page preload keeps the mode in memory, so every document needs it again after a navigation.
    // The setting is read now rather than at tab creation: it can change while the app is open.
    wc.on('dom-ready', () => {
      if (!wc.isDestroyed()) wc.send(LINK_MODE_CHANNEL, this.behaviourSource?.().openLinksInQuickLook === true)
    })
    // Twice, like `injectIdentity` above and for the same reason: `did-navigate` is early enough that the
    // isolated world can still belong to the document being replaced, and a script that lands there is
    // discarded with it. `dom-ready` is the point where the new document exists, and the script refuses a
    // second run of itself, so the two can both fire.
    wc.on('dom-ready', () => {
      if (!wc.isDestroyed()) this.installRecordingCapture(record, wc.getURL())
    })
    wc.on('did-navigate', () => {
      refresh()
      const history = wc.navigationHistory
      this.traceSink?.({
        kind: 'navigate',
        tabId: record.id,
        url: wc.getURL(),
        isSameDocument: false,
        index: history.getActiveIndex(),
        length: history.length()
      })
      // The card was opened over *this* page. If the page navigates, the thing being glanced at is no
      // longer there, and leaving the card over the new page would be showing yesterday's answer.
      if (this.quickLookParentId === record.id) this.discardQuickLook()
      // The selection the card describes belongs to the document that is gone.
      if (this.selectionCardParentId === record.id) this.closeSelectionCard()
      // A zoom level belongs to the site, so it has to be re-applied when the site changes - the
      // view keeps the last factor otherwise, and following a link out of a zoomed site would carry
      // the zoom with it.
      this.applyStoredZoom(record)
      this.withdrawTabPermissions(record.id)
      const url = wc.getURL()
      // A recording is a sequence of pages the person moved through. Private pages are not reported: a skill
      // written from a private visit would carry that url into a file the skills folder keeps.
      if (!record.private && /^https?:/i.test(url)) this.recordingSink?.(url)
      // The capture script has to be in place before the person acts on this page. A private tab never gets
      // it, for the same reason it is not reported as a visit.
      this.installRecordingCapture(record, url)
      // A private tab is not visited as far as anything on disk is concerned: no history entry, no
      // activity line. Both are written down, and a page somebody opened privately that shows up in a
      // list tomorrow is the exact failure the mode exists to prevent.
      if (record.private) return
      if (!record.agent && /^https?:/i.test(url)) {
        this.onVisit?.({
          title: wc.getTitle() || url,
          url,
          owner: record.agent ? 'agent' : 'user',
          profileId: record.profileId ?? DEFAULT_PROFILE_ID
        })
      }
      // Recorded for every tab, not just the user's: an agent that navigated somewhere is exactly the
      // thing a person later wants to look up. `scrubUrl` decides what may be stored - internal pages
      // and non-http(s) urls produce no detail, and are skipped rather than logged as an empty visit.
      const navigatedTo = scrubUrl(url)
      if (navigatedTo !== '') {
        this.onActivity?.({ kind: 'navigate', label: wc.getTitle() || navigatedTo, detail: navigatedTo })
      }
    })
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      refresh()
      if (!isMainFrame) return
      const history = wc.navigationHistory
      this.traceSink?.({
        kind: 'navigate',
        tabId: record.id,
        url,
        isSameDocument: true,
        index: history.getActiveIndex(),
        length: history.length()
      })
    })
    /**
     * The failure path, for every tab including the agent's.
     *
     * `-3` is `ERR_ABORTED`, which is what every superseded navigation and every cancelled download
     * page reports; drawing an error for it would replace the page the user actually reached.
     * Subframes are excluded because an ad iframe that fails is not a failed page.
     */
    wc.on('did-fail-load', (_event, code, description, validatedURL, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      if (validatedURL === '' || validatedURL.startsWith('aster://') || validatedURL.startsWith('about:')) return
      // A suspended tab is loading about:blank on purpose; a failure there is not the user's page.
      if (record.suspendedUrl !== null) return
      const target = new URL('aster://error')
      target.searchParams.set('url', validatedURL)
      target.searchParams.set('code', String(code))
      target.searchParams.set('desc', description)
      record.loading = false
      this.publish()
      void wc.loadURL(target.toString()).catch(() => undefined)
    })
    wc.on('page-favicon-updated', (_event, favicons) => {
      // A private page's icon would be a request to that site from a shared session, and a record on
      // disk that the page was visited. Neither is something a private tab is allowed to cause.
      if (!record.private && !wc.isDestroyed()) this.faviconSink?.(wc.getURL(), favicons)
      refresh()
    })
    wc.on('render-process-gone', () => {
      record.crashed = true
      record.loading = false
      this.publish()
    })
    // Chromium's own report is the only signal a hung renderer gives. `responsive` is not the inverse event of a
    // crash: a page can recover, and the state machine needs to hear that or the dialog outlives the hang.
    wc.on('unresponsive', () => this.noteHang(record.id, 'unresponsive'))
    wc.on('responsive', () => this.noteHang(record.id, 'responsive'))
    /**
     * Every `window.open` in this page, sorted by what the person did to cause it.
     *
     * The owner answers first (`windowOpenSink`): a private window keeps the popup in its own window, a
     * Little Window replaces its one page, and a regular window may send a popup to a Little Window per
     * the newWindowTarget setting. When the owner answers `tab`, the page's own contents are adopted
     * (`createWindow`) so `window.opener` survives, and the disposition decides whether the tab comes to
     * the front; the old every-request-is-background rule is what made a clicked link look dead.
     */
    wc.setWindowOpenHandler((details) => {
      const decision = this.windowOpenSink?.(details.url, details.disposition, details.features) ?? 'tab'
      if (decision === 'deny') return { action: 'deny' }
      const plan = planWindowOpen(details)
      // A timer or a page with no click behind it may not open a sized popup; a link click never is one.
      if (plan.popup && !hasRecentInput(this.lastInputAt.get(wc), Date.now())) return { action: 'deny' }
      if (decision !== 'tab') {
        this.windowOpenAct?.(decision, details.url)
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        // The opened page is a tab in its own right: closing the page that opened it must not close a
        // sign-in flow that is still waiting on it.
        outlivesOpener: true,
        createWindow: (windowOptions) => {
          const opened = openedWebContents(windowOptions)
          return this.adoptOpenTab(record, details.url, plan.active, opened).view.webContents
        }
      }
    })
    // Bound here rather than in createTab: every tab gets one, and the context is computed per
    // popup so a tab that navigated says "can go back" only once it actually can.
    attachContextMenu(wc, {
      runtime: menuRuntime,
      window: this.win,
      language: () => this.uiLanguage?.() ?? 'zh-CN',
      run: (id) => {
        // Rows answered here rather than forwarded: the page's own facts (the selection) are in this
        // process. A row that a menu offers and nothing handles is the failure the menu gates exist to
        // refuse.
        if (id === 'page:reader') {
          void this.openReader(record.id)
          return
        }
        if (id === 'page:translateSelection') {
          void this.translateSelection(record)
          return
        }
        if (!this.win.isDestroyed()) this.win.webContents.send('aster:action', id)
      },
      // The link menu's own row: the address comes from the menu event, not from the tab, so it can
      // only be opened from here. No box is known (a native menu has none), so the card grows from the
      // page's middle.
      openLink: (url) => {
        this.openQuickLook(url, { parentId: record.id })
      },
      writeText: (text) => clipboard.writeText(text),
      context: () => ({
        hasTab: true,
        ownership: record.agent ? 'agent' : 'user',
        originAgent: record.agentOwned === true,
        canGoBack: record.canGoBack,
        canGoForward: record.canGoForward,
        loading: record.loading
      })
    })
  }

  private resolvePermission(id: string, result: ConfirmActionResult): void {
    const entry = this.permissions.get(id)
    if (!entry) return
    // Read before the card is deleted: the summary is the only human-readable description of what was
    // asked for, and a permission entry without it says nothing later.
    const card = this.activeCards.get(id)
    this.permissions.delete(id)
    this.activeCards.delete(id)
    clearTimeout(this.permissionTimers.get(id))
    this.permissionTimers.delete(id)
    entry(result)
    if (card) {
      // Every way a card ends - allowed, denied, timed out, window closed, round stopped - comes through
      // here, so the answer is emitted at this one exit instead of at each caller. The tab leaves
      // "waiting for you" for the same reason the agent stopped waiting: the question is over, whichever
      // way it ended. A card with no tab (a url-only confirmation) has none to clear.
      if (card.tabId !== undefined) this.applyPresence(card.tabId, 'input:answer')
      this.onActivity?.({
        kind: 'permission',
        label: card.summary,
        detail: `${card.action} ${result.allowed ? 'allowed' : 'denied'}`,
        ok: result.allowed === true
      })
    }
    const next = [...this.activeCards.values()][0] ?? null
    this.onPermission?.(next)
  }

  private withdrawTabPermissions(tabId: number): void {
    for (const [id, card] of [...this.activeCards.entries()]) {
      if (card.tabId !== tabId) continue
      this.resolvePermission(id, { allowed: false, changed: true })
    }
  }

  /**
   * Show a tab beside the active one, or stop showing it with `null`.
   *
   * Refuses to split onto the active tab (it would draw the same view twice, and the second draw
   * wins the pixels) and onto a tab that does not exist. Both refusals are silent to the caller but
   * visible in the returned state, which is what the UI renders.
   */
  setSplit(id: number | null): number | null {
    if (id !== null && (id === this.activeId || !this.tabs.has(id))) return this.splitId
    this.splitId = id
    for (const record of this.tabs.values()) this.applyBounds(record.view)
    // The card was laid out inside the active pane; a split moves that pane to the left half.
    const area = this.pageAreaFor(this.quickLookParentId)
    if (area !== null) this.quickLook?.relayout(area)
    this.relayoutSelectionCard()
    this.linkStatus.relayout()
    this.refreshAgentOverlay()
    this.publish()
    return this.splitId
  }

  splitTabId(): number | null {
    return this.splitId
  }

  /**
   * Hide the page while a modal is open.
   *
   * A tab is a `WebContentsView`, and a view is a native layer above the window's DOM: a React
   * dialog drawn over the page's rectangle is painted *under* it. That is why the palette and the
   * settings surface "did not open" - they opened, behind the page. A modal already means "you
   * cannot use the page", so hiding the view costs nothing a scrim was not already claiming.
   */
  setPageHidden(hidden: boolean): void {
    this.pageHidden = hidden
    for (const record of this.tabs.values()) record.view.setVisible(!hidden)
    this.quickLook?.setVisible(!hidden)
    this.selectionCard?.setVisible(!hidden)
    this.linkStatus.setCovered(hidden)
    this.agentOverlay?.setPageHidden(hidden)
    this.refreshAgentOverlay()
  }

  /**
   * Step the active tab's zoom and remember it for that site.
   *
   * The arithmetic lives in `zoom.ts` and the levels in `zoom-store.ts`; this method is only the
   * join between them and a live view. Returning the level that was applied - rather than nothing -
   * is what lets the renderer show it without asking a second question that could disagree.
   */
  /**
   * The page in front, for anything that acts on it rather than on the tab list.
   *
   * Returns null rather than throwing when there is no tab: every caller already has a case for
   * "there is nothing to act on" (a greyed menu item, a refusal message), and none of them wants
   * an exception in place of a sentence.
   */
  activePageContents(): Electron.WebContents | null {
    const record = this.activeId == null ? null : this.tabs.get(this.activeId)
    if (!record || record.view.webContents.isDestroyed()) return null
    return record.view.webContents
  }

  stepZoom(direction: 1 | -1): number {
    const record = this.activeId == null ? null : this.tabs.get(this.activeId)
    if (!record || record.view.webContents.isDestroyed()) return 1
    const url = record.view.webContents.getURL()
    const next = stepZoom(this.zoomStore?.levelFor(url) ?? 1, direction)
    this.zoomStore?.setLevel(url, next)
    record.view.webContents.setZoomFactor(next)
    return next
  }

  /** Back to 100%, forgetting the site's level. */
  resetZoom(): number {
    const record = this.activeId == null ? null : this.tabs.get(this.activeId)
    if (!record || record.view.webContents.isDestroyed()) return 1
    this.zoomStore?.setLevel(record.view.webContents.getURL(), 1)
    record.view.webContents.setZoomFactor(1)
    return 1
  }

  private applyStoredZoom(record: TabRecord): void {
    const wc = record.view.webContents
    if (wc.isDestroyed()) return
    wc.setZoomFactor(this.zoomStore?.levelFor(wc.getURL()) ?? 1)
  }

  private applyBounds(view: WebContentsView): void {
    if (!this.contentBounds) return
    view.setVisible(!this.pageHidden)
    // PANEL_RADIUS, the same number as --panel-radius in src/renderer/src/styles.css; tests/window-surface.test.ts
    // reads both and fails when they disagree.
    view.setBorderRadius(PANEL_RADIUS)

    const layout = this.splitId === null ? null : splitRects(this.contentBounds)
    let rect: Rect
    if (layout === null) {
      const { x, y, width, height } = this.contentBounds
      rect = {
        x: Math.max(0, Math.round(x)),
        y: Math.max(0, Math.round(y)),
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height))
      }
    } else {
      // Two panes. The right half belongs to the split tab, the left to the active one: reading order,
      // and it keeps the active tab where the eye already is when the split opens.
      const splitRecord = this.splitId === null ? undefined : this.tabs.get(this.splitId)
      const pane = splitRecord !== undefined && view === splitRecord.view ? layout.right : layout.left
      rect = { x: pane.x, y: pane.y, width: Math.max(1, pane.width), height: Math.max(1, pane.height) }
    }

    // The page a card is over steps back to .97 of its place: the card has to read as a card over a page,
    // and a page at the same size reads as a second tab in front of the first.
    if (this.quickLook !== null && this.quickLookParentId !== null) {
      const parent = this.tabs.get(this.quickLookParentId)
      if (parent !== undefined && parent.view === view) rect = behindRect(rect)
    }
    view.setBounds(rect)
  }

  /**
   * One tab as the renderer reads it.
   *
   * The site icon is looked up by the page's current address rather than stored on the record: the
   * cache knows an origin's icon, and a stored copy would go stale the moment the tab navigated.
   */
  private info(record: TabRecord): TabInfo {
    const icon = this.faviconSource?.(record.url) ?? undefined
    return {
      id: record.id,
      title: record.title,
      url: record.url,
      displayUrl: record.displayUrl,
      loading: record.loading,
      canGoBack: record.canGoBack,
      canGoForward: record.canGoForward,
      agent: record.agent,
      agentOwned: record.agentOwned,
      group: record.group,
      pinned: record.pinned,
      groupId: record.groupId,
      color: record.color,
      crashed: record.crashed,
      muted: record.muted,
      private: record.private,
      ...(record.shellPage === null ? {} : { shellPage: record.shellPage }),
      ...(icon === undefined ? {} : { favicon: icon }),
      ...(record.profileId === null ? {} : { profileId: record.profileId })
    }
  }

  private publish(): void {
    this.emit({ type: 'tabs', tabs: this.listTabs(), activeId: this.activeId, groups: this.listGroups() })
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.saveNow(), 750)
  }

  private saveNow(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    if (!this.persistSession) return
    const save = this.saver ?? sessionSaver
    try {
      save?.(this.sessionState())
    } catch {
      // Persistence failures must not break browsing.
    }
  }
}

/**
 * The in-memory session a private tab lives in.
 *
 * Created once and reused, because creating one per tab would also give each tab its own cookies -
 * so signing in on one private tab would not carry to the next, which is not what anybody expects
 * from "private". No `persist:` prefix is the whole mechanism: Electron keeps it off disk.
 */
let privateSession: Electron.Session | null = null
export function privateSessionFor(): Electron.Session {
  if (privateSession === null) {
    privateSession = session.fromPartition('aster-private', { cache: false })
  }
  return privateSession
}

/**
 * A private window's own in-memory session.
 *
 * The partition name is supplied by the registry and has no `persist:` prefix, so Chromium never
 * writes it. It is deliberately not the shared `aster-private` above: two private windows are two
 * independent sessions, and closing one must not clear cookies the other is still using.
 */
export function inMemorySessionFor(partition: string): Electron.Session {
  return session.fromPartition(partition, { cache: false })
}

/**
 * Chrome extension tab bookkeeping: the extension library tracks a tab by its `webContents` and its
 * window, and has to be told when one is opened, switched to and closed. An interface rather than the
 * library's class so this file stays testable without Electron's extension engine.
 *
 * Private tabs are never passed in. That is the isolation rule: an extension inside the browser has
 * the same view of a private page as one outside it - none.
 */
export interface ExtensionTabSink {
  addTab: (contents: Electron.WebContents, window: Electron.BaseWindow) => void
  removeTab: (contents: Electron.WebContents) => void
  selectTab: (contents: Electron.WebContents) => void
  /** A tab closed: the recently-closed list changed. Only non-private closes are reported. */
  tabClosed: () => void
}

let extensionTabs: ExtensionTabSink | null = null
export function setExtensionTabs(sink: ExtensionTabSink | null): void {
  extensionTabs = sink
}

export let sessionSaver: ((state: SessionSnapshot) => void) | null = null
export function setSessionSaver(saver: typeof sessionSaver): void {
  sessionSaver = saver
}
/**
 * The keyboard binder, handed in rather than imported.
 *
 * A tab view takes focus whenever the page is clicked, and `before-input-event` only fires on the
 * webContents that has focus - so the window's own subscription covers the case where nobody is
 * using the page. Every view has to be attached as it is created, and this is where they are.
 */
let shortcutBinder: { attach: (contents: Electron.WebContents) => void } | null = null

export function setShortcutBinder(binder: { attach: (contents: Electron.WebContents) => void }): void {
  shortcutBinder = binder
}

export function normalizeUrl(input: string): string {
  const value = input.trim()
  if (!value) return NEW_TAB_URL
  if (/^(https?|aster|file|about):/i.test(value)) return value
  if (/^localhost(:\d+)?(\/|$)/i.test(value)) return `http://${value}`
  if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(:\d+)?(\/|$)/i.test(value)) return `https://${value}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(value)}`
}

export { NEW_TAB_URL }
