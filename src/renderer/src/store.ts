import { create } from 'zustand'
import type { AgentMessageDelta, AgentState, ChatSummary, PermissionCard, TabGroupInfo, TabInfo } from '../../shared/types'
import type { WindowKind } from '../../shared/window-model'
import { applyPresenceSnapshot, type PresenceView } from '../../shared/presence-snapshot'
import type { PublicSettings } from './bridge'
import type { RunTabsOffer } from '../../shared/agent-run-tabs'
import type { MarketView } from '../../shared/skill-market'
import type { SkillSuggestionsView } from '../../shared/skill-suggestions'
import { toastAfter, type Toast, type ToastAction } from './toast-model'
import { starNoticeAfter, type StarNotice, type StarNoticeKind } from './star-model'
import { STAR_BAR_MS } from './star-model'
import { applyAgentMessageDelta } from './agent-delta'

export type TabOwnership = 'user' | 'agent'

/**
 * What a group-editor panel is open for. Renderer-only: the editor asks for a name, and only a submitted
 * form reaches main. Keeping the open editor here rather than in the sidebar lets the action dispatcher
 * (which has no access to the sidebar's local state) start it from a menu row.
 */
export type GroupEdit =
  | { readonly kind: 'create'; readonly moveTabId?: number }
  | { readonly kind: 'rename'; readonly groupId: string }

/**
 * A request from another surface - the address bar's sparkle, the skills page - to open the
 * composer's run card. The composer is component state, so the request crosses over in the store;
 * `id` lets the composer tell a second request for the same skill from the one it just handled.
 */
export interface SkillRunRequest {
  readonly id: number
  readonly skill: string
  /** Text the offer already carried, sent as the run's instruction context. */
  readonly text?: string
  readonly seed?: Record<string, string>
}

/** One tab's agent state, exactly as `aster:agent:presence` reports it. */
export type TabPresence = PresenceView

/** Per-tab take-over state. Kept beside `tabs` rather than on TabInfo because it is
 *  renderer-local: it must survive until main reports the new ownership back. */
export interface TabAccess {
  ownership: TabOwnership
  busy: boolean
  error: string | null
}

interface ShellStore {
  tabs: TabInfo[]
  activeId: number | null
  maximized: boolean
  /** Which window this shell is drawn in. A private window hides the agent surface. */
  windowKind: WindowKind
  setWindowKind: (kind: WindowKind) => void
  /** The "hold to quit" prompt is up. Renderer-only: main decides when it shows. */
  quitWarning: boolean
  setQuitWarning: (warning: boolean) => void
  agentOpen: boolean
  /** The run card another surface asked the composer to open, or null. */
  skillRunRequest: SkillRunRequest | null
  requestSkillRun: (request: Omit<SkillRunRequest, 'id'>) => void
  clearSkillRunRequest: (id: number) => void
  /** The tab shown beside the active one, or null. Mirrors what the main process decided. */
  splitId: number | null
  setSplitId: (id: number | null) => void
  settingsOpen: boolean
  /** The Settings section another surface asked for; consumed by the page when it opens. */
  settingsSection: string | null
  /** The settings row another surface asked for; cleared when applied, dismissed, or overridden. */
  settingsAnchor: string | null
  /** Opens Settings on one section (and optional row) in the same update, so it cannot paint the old pane first. */
  openSettings: (section?: string, anchor?: string) => void
  consumeSettingsSection: () => string | null
  clearSettingsAnchor: () => void
  /**
   * How many overlays that are not store flags are covering the page right now.
   *
   * The address bar's suggestion list and its offer card live in `chrome.tsx`'s local state, so
   * `MODAL_FLAGS` - the list built from store flags - cannot name them, and for a release they were
   * painted under the page view exactly like the palette used to be. A count rather than a boolean
   * because two of them can be true at once, and the one that closes first must not lift the page.
   */
  coveringPage: number
  coverPage: (add: boolean) => void
  chatListOpen: boolean
  /**
   * The first-run import wizard is on screen. Renderer-local: it is a DOM overlay drawn over the
   * page's rectangle, so the page has to yield while it is open or the wizard is painted underneath.
   */
  firstRunOpen: boolean
  setFirstRunOpen: (open: boolean) => void
  /**
   * The extension "add this?" prompt is on screen. Same rule as `firstRunOpen`: an overlay over the
   * native page view is invisible unless the view is hidden.
   */
  extensionPromptOpen: boolean
  setExtensionPromptOpen: (open: boolean) => void
  settings: PublicSettings | null
  /** The suggestion ledger's latest answer: offers, the sidebar's count, and when it last looked. */
  suggestions: SkillSuggestionsView
  setSuggestions: (view: SkillSuggestionsView) => void
  /** The market's last view, pushed after a fetch or an add/update. */
  market: MarketView | null
  setMarket: (view: MarketView) => void
  chats: ChatSummary[]
  /** User-defined tab groups, pushed with every tab event. */
  groups: TabGroupInfo[]
  /** The inline group editor, or null when it is closed. */
  groupEdit: GroupEdit | null
  setGroupEdit: (edit: GroupEdit | null) => void
  /** The tab whose "move to group" picker is open, or null. */
  moveTabTarget: number | null
  setMoveTabTarget: (tabId: number | null) => void
  /** The group whose colour swatches are open, or null. */
  recolorGroupId: string | null
  setRecolorGroupId: (groupId: string | null) => void
  permission: PermissionCard | null
  /** The tabs the last run opened, waiting under its reply. */
  runTabs: RunTabsOffer | null
  setRunTabs: (offer: RunTabsOffer | null) => void
  agent: AgentState
  tabAccess: Record<number, TabAccess>
  setTabAccess: (id: number, patch: Partial<TabAccess>) => void
  /**
   * Per-tab agent state, pushed by `aster:event { type: 'presence' }`.
   *
   * `presenceSeq` is kept beside it because a snapshot answering a panel's opening can arrive after a newer
   * push; applying it would move the strip backwards. An event with a sequence that is not newer is dropped.
   */
  presence: Record<number, TabPresence>
  presenceSeq: number
  setPresence: (seq: number, tabs: Record<number, TabPresence>) => void
  setTabs: (tabs: TabInfo[], activeId: number | null, groups?: TabGroupInfo[]) => void
  setAgent: (state: AgentState) => void
  /** Streaming update: replace one message, keeping every other message's object identity. */
  setAgentMessage: (delta: AgentMessageDelta) => void
  setSettings: (settings: PublicSettings) => void
  setChats: (chats: ChatSummary[]) => void
  setPermission: (permission: PermissionCard | null) => void
  setMaximized: (maximized: boolean) => void
  setAgentOpen: (open: boolean) => void
  setSettingsOpen: (open: boolean) => void
  /**
   * The find bar is NOT modal: it takes a row above the page and the page yields that space.
   * Hiding the page instead - what the palette and settings dialogs do - would hide the very thing
   * the user is searching for.
   */
  findOpen: boolean
  setFindOpen: (open: boolean) => void
  setChatListOpen: (open: boolean) => void
  /** The command palette's visibility. Renderer-only: palette:open is in RENDERER_ONLY. */
  paletteOpen: boolean
  setPaletteOpen: (open: boolean) => void
  /**
   * Bumped to ask the address bar to take focus. A counter rather than a boolean because the same
   * request twice in a row must focus twice; a boolean would already be true the second time and
   * the effect would not run again.
   */
  addressFocusSignal: number
  focusAddress: () => void
  /**
   * Closed tabs, newest last, so tabs:reopen can bring one back. Bounded: a browser that keeps
   * every tab a session ever closed is a memory leak wearing an undo feature.
   */
  closedTabs: TabInfo[]
  pushClosedTab: (tab: TabInfo) => void
  popClosedTab: () => TabInfo | undefined
  /** The sidebar's Ctrl/Shift selection, in visible order. Renderer-local; main never needs it. */
  selectedTabIds: number[]
  selectionAnchor: number | null
  setSelection: (ids: number[], anchor: number | null) => void
  /** Take the newest `count` tabs off the closed stack, in the order they were pushed. */
  popClosedTabs: (count: number) => TabInfo[]
  /** The one transient notice slot, with at most one undo action. */
  toast: Toast | null
  showToast: (text: string, action?: ToastAction) => void
  dismissToast: (id: number) => void
  /** The bookmark bar under the address bar. One at a time; the store owns its 2.5s expiry. */
  starNotice: StarNotice | null
  showStarNotice: (kind: StarNoticeKind, url: string, title: string) => void
  dismissStarNotice: (id: number) => void
  /** Stop the expiry while a title is being edited, and start it again afterwards. */
  holdStarNotice: (id: number) => void
  releaseStarNotice: (id: number) => void
}

/** Ownership of a tab, in priority order:
 *  1. what this renderer already knows (a take-over it just performed),
 *  2. what main declared on TabInfo (`ownership`, once the main side fills it in),
 *  3. the fallback: a tab an agent opened belongs to the agent until taken over.
 * Step 3 is why (2) can stay optional — the renderer and main sides land independently,
 * and the UI is correct in both states without either side waiting for the other. */
export function resolveOwnership(tab: TabInfo, access?: TabAccess): TabOwnership {
  if (access) return access.ownership
  const declared = (tab as { ownership?: TabOwnership }).ownership
  return declared ?? (tab.agent ? 'agent' : 'user')
}

function initialAccess(tabs: TabInfo[], id: number, map: Record<number, TabAccess>): TabAccess {
  const existing = map[id]
  if (existing) return existing
  const tab = tabs.find((item) => item.id === id)
  return { ownership: tab ? resolveOwnership(tab) : 'agent', busy: false, error: null }
}

/** How many closed tabs tabs:reopen can walk back. */
export const CLOSED_TAB_LIMIT = 20

/** Monotonic run-request ids: two clicks on the same skill must be two different requests. */
let skillRunRequestSeq = 0

const emptyAgent: AgentState = {
  status: 'idle',
  configured: false,
  providerLabel: '',
  model: '',
  messages: []
}

/**
 * Every store flag that puts a DOM overlay over the page.
 *
 * A list, not a `a || b || c` expression at the call site, because the two drift apart in one
 * direction only: declaring a flag is one added line, while adding it to an expression is a line
 * someone has to remember to edit. `providerOpen` was declared and forgotten exactly that way, and
 * the dialog opened behind the page for a whole release.
 *
 * Adding a flag is not enough to hide the page - it has to be named here, and the gate in
 * tests/modal-layering checks that every *Open field is either listed or explained.
 */
export const MODAL_FLAGS = [
  'paletteOpen',
  'settingsOpen',
  'chatListOpen',
  'firstRunOpen',
  'extensionPromptOpen'
] as const

export type ModalFlag = (typeof MODAL_FLAGS)[number]

export const useShell = create<ShellStore>((set, get) => ({
  tabs: [],
  activeId: null,
  maximized: false,
  windowKind: 'regular',
  quitWarning: false,
  agentOpen: true,
  skillRunRequest: null,
  splitId: null,
  settingsOpen: false,
  settingsSection: null,
  settingsAnchor: null,
  coveringPage: 0,
  coverPage: (add) => set((state) => ({ coveringPage: Math.max(0, state.coveringPage + (add ? 1 : -1)) })),
  firstRunOpen: false,
  extensionPromptOpen: false,
  findOpen: false,
  chatListOpen: false,
  paletteOpen: false,
  addressFocusSignal: 0,
  closedTabs: [],
  selectedTabIds: [],
  selectionAnchor: null,
  toast: null,
  starNotice: null,
  settings: null,
  suggestions: { offers: [], pending: 0, learnedAt: 0, declined: 0 },
  setSuggestions: (suggestions) => set({ suggestions }),
  market: null,
  setMarket: (market) => set({ market }),
  chats: [],
  groups: [],
  groupEdit: null,
  moveTabTarget: null,
  recolorGroupId: null,
  permission: null,
  runTabs: null,
  setRunTabs: (runTabs) => set({ runTabs }),
  agent: emptyAgent,
  tabAccess: {},
  presence: {},
  presenceSeq: 0,
  setPresence: (seq, tabs) =>
    set((state) => {
      const applied = applyPresenceSnapshot(
        { seq: state.presenceSeq, tabs: state.presence },
        { seq, tabs }
      )
      return applied === null ? {} : { presence: applied.tabs, presenceSeq: applied.seq }
    }),
  setTabAccess: (id, patch) =>
    set((state) => ({
      tabAccess: { ...state.tabAccess, [id]: { ...initialAccess(state.tabs, id, state.tabAccess), ...patch } }
    })),
  setTabs: (tabs, activeId, groups) =>
    set((state) => {
      // A closed tab cannot stay selected: Ctrl+W would then count a row that is not on screen.
      const alive = new Set(tabs.map((tab) => tab.id))
      const selectedTabIds = state.selectedTabIds.filter((id) => alive.has(id))
      const selectionAnchor = state.selectionAnchor !== null && alive.has(state.selectionAnchor) ? state.selectionAnchor : null
      return { tabs, activeId, groups: groups ?? state.groups, selectedTabIds, selectionAnchor }
    }),
  setGroupEdit: (groupEdit) => set({ groupEdit }),
  setMoveTabTarget: (moveTabTarget) => set({ moveTabTarget }),
  setRecolorGroupId: (recolorGroupId) => set({ recolorGroupId }),
  setAgent: (agent) =>
    set((state) => {
      const incoming = agent.revision
      const current = state.agent.revision
      if (incoming !== undefined && current !== undefined && incoming <= current) return {}
      // A frame that does not describe the engine catalog must not erase one we already know. The crash
      // relay is exactly that: it carries a status and an error, and the composer's send gate reads the
      // catalog. Dropping it would tell a person who can run a turn that no engine exists, at the one
      // moment the screen promises "it will start again on your next prompt".
      if (agent.engines !== undefined) return { agent }
      const known = state.agent.engines
      return { agent: known === undefined ? agent : { ...agent, engines: known } }
    }),
  setAgentMessage: (delta) =>
    set((state) => {
      const agent = applyAgentMessageDelta(state.agent, delta)
      return agent === null ? {} : { agent }
    }),
  setSplitId: (splitId) => set({ splitId }),
  setSettings: (settings) => set({ settings }),
  setChats: (chats) => set({ chats }),
  setPermission: (permission) => set({ permission }),
  setMaximized: (maximized) => set({ maximized }),
  setWindowKind: (windowKind) => set({ windowKind }),
  setQuitWarning: (quitWarning) => set({ quitWarning }),
  setAgentOpen: (agentOpen) => set({ agentOpen }),
  requestSkillRun: (request) => {
    skillRunRequestSeq += 1
    set({ skillRunRequest: { ...request, id: skillRunRequestSeq } })
  },
  clearSkillRunRequest: (id) =>
    set((state) => (state.skillRunRequest?.id === id ? { skillRunRequest: null } : {})),
  setSettingsOpen: (settingsOpen) =>
    set(settingsOpen ? { settingsOpen: true } : { settingsOpen: false, settingsAnchor: null }),
  openSettings: (section, anchor) =>
    set({
      settingsOpen: true,
      settingsSection: section ?? null,
      settingsAnchor: anchor ?? null
    }),
  consumeSettingsSection: () => {
    const section = get().settingsSection
    if (section !== null) set({ settingsSection: null })
    return section
  },
  clearSettingsAnchor: () => set((state) => (state.settingsAnchor === null ? {} : { settingsAnchor: null })),
  setFirstRunOpen: (firstRunOpen) => set({ firstRunOpen }),
  setExtensionPromptOpen: (extensionPromptOpen) => set({ extensionPromptOpen }),
  setFindOpen: (findOpen) => set({ findOpen }),
  setChatListOpen: (chatListOpen) => set({ chatListOpen }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  focusAddress: () => set((state) => ({ addressFocusSignal: state.addressFocusSignal + 1 })),
  pushClosedTab: (tab) =>
    set((state) => ({ closedTabs: [...state.closedTabs, tab].slice(-CLOSED_TAB_LIMIT) })),
  popClosedTab: (): TabInfo | undefined => {
    const stack = get().closedTabs
    const tab = stack.at(-1)
    if (tab) set({ closedTabs: stack.slice(0, -1) })
    return tab
  },
  setSelection: (selectedTabIds, selectionAnchor) => set({ selectedTabIds, selectionAnchor }),
  popClosedTabs: (count: number): TabInfo[] => {
    const stack = get().closedTabs
    if (count <= 0) return []
    const taken = stack.slice(-count)
    set({ closedTabs: stack.slice(0, -count) })
    return taken
  },
  showToast: (text, action) => set((state) => ({ toast: toastAfter(state.toast, text, action) })),
  dismissToast: (id) =>
    set((state) => (state.toast?.id === id ? { toast: null } : {})),
  showStarNotice: (kind, url, title) => {
    const current = get().starNotice
    // The local press and main's `bookmark-added` broadcast describe the same save. Bumping the id twice
    // restarted the 2.5s clock, which is how the bar outlived its window; an identical notice keeps the
    // one already shown and the timer it started.
    if (current !== null && current.kind === kind && current.url === url && current.title === title) return
    const next = starNoticeAfter(current, kind, url, title)
    set({ starNotice: next })
    armStarBar(next.id)
  },
  dismissStarNotice: (id) => {
    disarmStarBar()
    set((state) => (state.starNotice?.id === id ? { starNotice: null } : {}))
  },
  holdStarNotice: (id) => {
    if (get().starNotice?.id === id) disarmStarBar()
  },
  releaseStarNotice: (id) => {
    if (get().starNotice?.id === id) armStarBar(id)
  }
}))

/**
 * The bar's timer lives in the store, not in a component effect.
 *
 * The effect version was cleared and re-created on every render that touched its dependencies, and a
 * bar whose dismissal depends on which component happened to stay mounted is a bar that can stay
 * forever. One slot, one timer, replaced with the notice it belongs to.
 */
let starBarTimer: number | null = null

const disarmStarBar = (): void => {
  if (starBarTimer !== null) window.clearTimeout(starBarTimer)
  starBarTimer = null
}

const armStarBar = (id: number): void => {
  disarmStarBar()
  starBarTimer = window.setTimeout(() => {
    starBarTimer = null
    useShell.setState((state) => ({
      starNotice: state.starNotice?.id === id ? null : state.starNotice
    }))
  }, STAR_BAR_MS)
}
