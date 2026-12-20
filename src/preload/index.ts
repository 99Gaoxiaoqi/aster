import { contextBridge, ipcRenderer } from 'electron'
import { injectBrowserAction } from 'electron-chrome-extensions/browser-action'
import type { ActionId } from '../shared/actions'
import type { AdblockReport } from '../main/adblock-store'
import type { RankedVisit } from '../main/history-rank'
import type { SiteTrust } from '../shared/site-info'
import type { RouteAddResult, RouteRuleInput } from '../main/route-rules'
import type { BookmarkEntry, DownloadRow, HistoryListEntry, MarketMutation, PublicSettings, RepeatableTaskInput, RepeatableTaskRow, ScheduledSpec, ScheduledTaskRow, SettingsResetResult, SettingsResetTable, SkillListRow, SkillSettings } from '../shared/ipc'
import type { SearchProviderId, SearchState } from '../shared/search'
import type {
  SettingsBackupApplyResult,
  SettingsBackupExportResult,
  SettingsBackupPreviewResult,
  SettingsBackupUndoResult
} from '../shared/settings-backup'
import type { MediaDownloadResult, MediaItem, MediaQuality, MediaToolsState } from '../shared/media'
import type { ExtensionState } from '../shared/extensions'
import type { MarketView } from '../shared/skill-market'
import type { SkillSuggestionsView } from '../shared/skill-suggestions'
import type { SkillOfferRequest, SkillOfferResult } from '../shared/skill-offer'
import type { SkillSchedule } from '../shared/skill-file'
import type { SiteLessonRow } from '../shared/ipc'
import type { NewRemoteKey, RemoteState } from '../shared/remote'
import type { DropTarget } from '../shared/tab-drag'
import type { OrganizeApplied, OrganizeResult } from '../shared/tab-organize'

/** What "suggest" resolves to: a proposal, or the named reason there is none. */
type OrganizeAnswer = OrganizeResult
import type {
  ImportPreview,
  ImportRequest,
  ImportRunAnswer,
  ImportSourceInfo
} from '../shared/import'
import type { WindowKind } from '../shared/window-model'
import type { SignInRow } from '../shared/signins'
import type {
  AgentModelsSettings,
  AgentState,
  AgentMessage,
  AppearanceSettings,
  AsterEvent,
  ChatSummary,
  CreateTabOptions,
  McpState,
  PromptRequest,
  ProviderConfig,
  TabGroupInfo,
  TabInfo,
  Rect,
  ConfirmAction
} from '../shared/types'

// The shell draws extension buttons: this registers the `<browser-action>` custom element in the
// page's world, its icon and dialog plumbing, before React mounts anything.
injectBrowserAction()

type EventMessage = AsterEvent

const api = {
  auth: {
    answer: (id: string, username?: string, password?: string) =>
      ipcRenderer.invoke(
        'aster:auth:answer',
        typeof username === 'string' && typeof password === 'string'
          ? { id, username, password }
          : { id, cancel: true }
      ) as Promise<boolean>
  },
  window: {
    minimize: () => ipcRenderer.invoke('aster:window:minimize'),
    maximize: () => ipcRenderer.invoke('aster:window:maximize') as Promise<boolean>,
    fullscreen: () => ipcRenderer.invoke('aster:window:fullscreen') as Promise<boolean>,
    close: () => ipcRenderer.invoke('aster:window:close'),
    isMaximized: () => ipcRenderer.invoke('aster:window:isMaximized') as Promise<boolean>,
    /** A new regular window (Ctrl+N). */
    new: () => ipcRenderer.invoke('aster:window:new') as Promise<boolean>,
    /** Which kind of window this renderer is in; private windows hide the agent surface. */
    kind: () => ipcRenderer.invoke('aster:window:kind') as Promise<WindowKind>,
    quit: () => ipcRenderer.invoke('aster:app:quit') as Promise<void>
  },
  little: {
    /** The Little Window's one action: move its page into the most recent regular window. */
    moveToAster: () => ipcRenderer.invoke('aster:little:moveToAster') as Promise<boolean>
  },
  tabs: {
    list: () => ipcRenderer.invoke('aster:tabs:list') as Promise<TabInfo[]>,
    create: (options: CreateTabOptions = {}) => ipcRenderer.invoke('aster:tabs:create', options) as Promise<TabInfo>,
    activate: (id: number) => ipcRenderer.invoke('aster:tabs:activate', id),
    close: (id: number) => ipcRenderer.invoke('aster:tabs:close', id),
    /** Replace the window's user tabs with these urls, in the profile now on screen. */
    reopen: (urls: string[], activeIndex: number) => ipcRenderer.invoke('aster:tabs:replay', urls, activeIndex),
    /** Closes every tab but the active one; the answer carries what can be reopened. */
    closeOthers: () =>
      ipcRenderer.invoke('aster:tabs:closeOthers') as Promise<{
        closed: number
        restorable: Array<{ url: string; title: string }>
      }>,
    navigate: (id: number | undefined, input: string) => ipcRenderer.invoke('aster:tabs:navigate', id, input),
    back: (id?: number) => ipcRenderer.invoke('aster:tabs:back', id),
    forward: (id?: number) => ipcRenderer.invoke('aster:tabs:forward', id),
    reload: (id?: number) => ipcRenderer.invoke('aster:tabs:reload', id),
    stop: (id?: number) => ipcRenderer.invoke('aster:tabs:stop', id),
    /** A small picture of a tab, for the hover preview. Null when it cannot be captured. */
    translatePage: (id?: number) => ipcRenderer.invoke('aster:page:translatePage', id) as Promise<boolean>,
    translateOriginal: (id?: number) => ipcRenderer.invoke('aster:page:translateOriginal', id) as Promise<boolean>,
    translateSite: (id?: number) => ipcRenderer.invoke('aster:page:translateSite', id) as Promise<boolean>,
    reader: (id?: number) => ipcRenderer.invoke('aster:page:reader', id) as Promise<boolean>,
    createPrivate: () => ipcRenderer.invoke('aster:tabs:newPrivate') as Promise<TabInfo | null>,
    setMuted: (id: number, muted: boolean) => ipcRenderer.invoke('aster:tabs:setMuted', id, muted) as Promise<TabInfo | null>,
    peek: (id: number) => ipcRenderer.invoke('aster:tabs:peek', id) as Promise<{ tabId: number; dataUrl: string } | null>,
    /** Show a tab beside the active one, or null to stop. */
    setSplit: (id: number | null) => ipcRenderer.invoke('aster:tabs:setSplit', id) as Promise<number | null>,
    splitId: () => ipcRenderer.invoke('aster:tabs:splitId') as Promise<number | null>,
    takeOver: (id: number) => ipcRenderer.invoke('aster:tabs:takeOver', id) as Promise<TabInfo>,
    handBack: (id: number) => ipcRenderer.invoke('aster:tabs:handBack', id) as Promise<TabInfo>,
    /** One drag: the target says pinned/group and the row to insert before. Applied atomically in main. */
    move: (id: number, target: DropTarget) => ipcRenderer.invoke('aster:tabs:move', id, target) as Promise<boolean>,
    setPinned: (id: number, pinned: boolean) =>
      ipcRenderer.invoke('aster:tabs:setPinned', id, pinned) as Promise<TabInfo | null>
  },
  groups: {
    list: () => ipcRenderer.invoke('aster:groups:list') as Promise<TabGroupInfo[]>,
    create: (name: string, color: string) =>
      ipcRenderer.invoke('aster:groups:create', name, color) as Promise<TabGroupInfo | null>,
    rename: (id: string, name: string) =>
      ipcRenderer.invoke('aster:groups:setName', id, name) as Promise<TabGroupInfo[]>,
    setColor: (id: string, color: string) =>
      ipcRenderer.invoke('aster:groups:setColor', id, color) as Promise<TabGroupInfo[]>,
    setCollapsed: (id: string, collapsed: boolean) =>
      ipcRenderer.invoke('aster:groups:setCollapsed', id, collapsed) as Promise<TabGroupInfo[]>,
    remove: (id: string) => ipcRenderer.invoke('aster:groups:remove', id) as Promise<TabGroupInfo[]>
  },
  /**
   * Organising by purpose: ask for a proposal, then apply or undo **that** one.
   *
   * The apply call takes no argument on purpose - main keeps the proposal it made, so the page cannot
   * describe a different arrangement than the one on screen and have it applied.
   */
  organize: {
    suggest: () => ipcRenderer.invoke('aster:organize:suggest') as Promise<OrganizeAnswer>,
    apply: () => ipcRenderer.invoke('aster:organize:apply') as Promise<OrganizeApplied>,
    undo: () => ipcRenderer.invoke('aster:organize:undo') as Promise<{ ok: boolean; restored: number }>
  },
  layout: {
    setContentBounds: (bounds: Rect) => ipcRenderer.invoke('aster:layout:setContentBounds', bounds),
    /** The page is a native view above the DOM: modals have to hide it to be visible at all. */
    setPageHidden: (hidden: boolean) => ipcRenderer.invoke('aster:layout:setPageHidden', hidden)
  },
  agent: {
    /**
     * One state per tab: who is driving it, and what it is doing.
     *
     * Read once when a panel opens; the `presence` event keeps it current afterwards. The sequence number is
     * what lets a reader drop a snapshot that arrived after a newer event - which is what a panel opening
     * mid-run always produces.
     */
    presence: () =>
      ipcRenderer.invoke('aster:agent:presence') as Promise<{
        seq: number
        tabs: Record<number, { state: string; holder: string; canStartRound: boolean; label: string }>
      }>,
    runTabs: () => ipcRenderer.invoke('aster:agent:runTabs') as Promise<{ replyId: string; tabIds: number[] } | null>,
    closeRunTabs: (replyId: string) =>
      ipcRenderer.invoke('aster:agent:closeRunTabs', replyId) as Promise<{
        closed: number
        restorable: Array<{ url: string; title: string }>
      }>,
    keepRunTabs: (replyId: string) => ipcRenderer.invoke('aster:agent:keepRunTabs', replyId) as Promise<boolean>,
    prompt: (request: PromptRequest) => ipcRenderer.invoke('aster:agent:prompt', request),
    stop: () => ipcRenderer.invoke('aster:agent:stop'),
    stopSubagent: (input: { callId: string; index: number }) =>
      ipcRenderer.invoke('aster:agent:stopSubagent', input) as Promise<boolean>,
    switchEngine: (input: { engineId: string; model: string; effort?: string | null }) =>
      ipcRenderer.invoke('aster:agent:switchEngine', input) as Promise<AgentState>,
    sendNow: (id: string) => ipcRenderer.invoke('aster:agent:sendNow', id) as Promise<AgentState>,
    queueRemove: (id: string) => ipcRenderer.invoke('aster:agent:queueRemove', id) as Promise<AgentState>,
    retry: () => ipcRenderer.invoke('aster:agent:retry') as Promise<AgentState>,
    state: () => ipcRenderer.invoke('aster:agent:state') as Promise<AgentState>,
    refreshEngines: () => ipcRenderer.invoke('aster:agent:refreshEngines') as Promise<AgentState | null>,
    chats: () => ipcRenderer.invoke('aster:agent:chats') as Promise<ChatSummary[]>,
    mcp: {
      states: () => ipcRenderer.invoke('aster:mcp:states') as Promise<McpState>,
      reload: () => ipcRenderer.invoke('aster:mcp:reload') as Promise<McpState>
    },
    chatNew: () => ipcRenderer.invoke('aster:agent:chatNew') as Promise<AgentState>,
    chatOpen: (id: string) => ipcRenderer.invoke('aster:agent:chatOpen', id) as Promise<AgentState>,
    chatRename: (id: string, name: string) =>
      ipcRenderer.invoke('aster:agent:chatRename', id, name) as Promise<AgentState>,
    chatDelete: (id: string) => ipcRenderer.invoke('aster:agent:chatDelete', id) as Promise<AgentState>,
    chatBranch: (messageId: string, chatId?: string) =>
      ipcRenderer.invoke('aster:agent:chatBranch', messageId, chatId) as Promise<AgentState>
  },
  /** Composer attachments on disk; the draft keeps the path this returns. */
  draftMedia: {
    put: (input: { chatId: string; id: string; mediaType: string; data: string }) =>
      ipcRenderer.invoke('aster:draft:put', input) as Promise<string>,
    read: (chatId: string, path: string) =>
      ipcRenderer.invoke('aster:draft:read', chatId, path) as Promise<{ mediaType: string; data: string } | null>,
    clear: (chatId: string) => ipcRenderer.invoke('aster:draft:clear', chatId) as Promise<boolean>
  },
  app: {
    version: () => ipcRenderer.invoke('aster:app:version'),
    checkUpdate: (feedUrl: string, current: string) => ipcRenderer.invoke('aster:update:check', feedUrl, current)
  },
  keybindings: {
    get: () => ipcRenderer.invoke('aster:keybindings:get'),
    save: (overrides: Record<string, string | null>) => ipcRenderer.invoke('aster:keybindings:save', overrides)
  },
  defaultBrowser: {
    status: () => ipcRenderer.invoke('aster:defaultBrowser:status') as Promise<{ answer: 'yes' | 'no' | 'unknown'; detail: string }>,
    open: () => ipcRenderer.invoke('aster:defaultBrowser:open') as Promise<{ opened: boolean }>
  },
  extensions: {
    state: () => ipcRenderer.invoke('aster:extensions:state') as Promise<ExtensionState>,
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('aster:extensions:setEnabled', id, enabled) as Promise<ExtensionState>,
    setPinned: (id: string, pinned: boolean) =>
      ipcRenderer.invoke('aster:extensions:setPinned', id, pinned) as Promise<ExtensionState>,
    remove: (id: string) => ipcRenderer.invoke('aster:extensions:remove', id) as Promise<ExtensionState>,
    loadUnpacked: () => ipcRenderer.invoke('aster:extensions:loadUnpacked') as Promise<ExtensionState>,
    installFile: () => ipcRenderer.invoke('aster:extensions:installFile') as Promise<ExtensionState>,
    reload: (id: string) => ipcRenderer.invoke('aster:extensions:reload', id) as Promise<ExtensionState>,
    openOptions: (id: string) => ipcRenderer.invoke('aster:extensions:openOptions', id) as Promise<unknown>,
    answerPrompt: (id: string, allowed: boolean) =>
      ipcRenderer.invoke('aster:extensions:answerPrompt', id, allowed) as Promise<ExtensionState>,
    /**
     * A folder installed without the native picker. Refused by main unless ASTER_TEST_HOOKS=1: it is
     * how a runtime check drives the real install path (prompt included) from a script.
     */
    debugLoadFolder: (folder: string) =>
      ipcRenderer.invoke('aster:extensions:testLoadFolder', folder) as Promise<ExtensionState>,
    toolbar: () =>
      ipcRenderer.invoke('aster:extensions:toolbar') as Promise<{
        tabId: number
        pinned: string[]
        partition: string | null
      }>
  },
  adblock: {
    state: () => ipcRenderer.invoke('aster:adblock:state') as Promise<AdblockReport>,
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('aster:adblock:setEnabled', enabled) as Promise<AdblockReport>,
    addRule: (rule: string) => ipcRenderer.invoke('aster:adblock:addRule', rule) as Promise<AdblockReport>,
    removeRule: (rule: string) => ipcRenderer.invoke('aster:adblock:removeRule', rule) as Promise<AdblockReport>,
    setSiteAllowed: (site: string, allowed: boolean) =>
      ipcRenderer.invoke('aster:adblock:setSiteAllowed', site, allowed) as Promise<AdblockReport>,
    setList: (id: string, enabled: boolean) =>
      ipcRenderer.invoke('aster:adblock:setList', id, enabled) as Promise<AdblockReport>,
    refreshLists: () => ipcRenderer.invoke('aster:adblock:refreshLists') as Promise<AdblockReport>
  },
  find: {
    start: (text: string, options: { forward: boolean; findNext: boolean }) =>
      ipcRenderer.invoke('aster:find:start', text, options) as Promise<{ started: boolean; reason: string }>,
    stop: () => ipcRenderer.invoke('aster:find:stop') as Promise<boolean>,
    onResult: (listener: (result: { current: number; total: number }) => void) => {
      const handler = (_event: unknown, result: { current: number; total: number }): void => listener(result)
      ipcRenderer.on('aster:find:result', handler)
      return () => ipcRenderer.removeListener('aster:find:result', handler)
    }
  },
  data: {
    counts: () => ipcRenderer.invoke('aster:data:counts'),
    clear: (kinds: string[]) => ipcRenderer.invoke('aster:data:clear', kinds),
    /** Put back what the last clear of a list removed, for the toast's undo. */
    undoClear: (kind: 'downloads' | 'activity') =>
      ipcRenderer.invoke('aster:data:undoClear', kind) as Promise<boolean>
  },
  import: {
    /** The browsers found on this machine, their profiles, and whether each is running. Read in the worker. */
    sources: () => ipcRenderer.invoke('aster:import:sources') as Promise<ImportSourceInfo[]>,
    /** What one source profile would bring, counted without importing. */
    preview: (choice: { sourceId: string; profileDir: string }) =>
      ipcRenderer.invoke('aster:import:preview', choice) as Promise<
        { counts: ImportPreview['counts']; problems: string[] } | null
      >,
    /** The run. `busy` is a real answer: a second import is refused while the first writes. */
    run: (request: ImportRequest) => ipcRenderer.invoke('aster:import:run', request) as Promise<ImportRunAnswer>
  },
  /** Sleeping idle tabs, a page thumbnail, and the CPU alarm. All three answer in main. */
  /** The connection verdict for a tab, for the address bar panel. */
  /** The engine's suggestions; [] when it is slow, down, or the query is too short to be worth asking. */
  suggest: {
    query: (text: string) => ipcRenderer.invoke('aster:suggest:query', text) as Promise<string[]>
  },
  site: {
    trust: (tabId: number) => ipcRenderer.invoke('aster:site:trust', tabId) as Promise<SiteTrust>
  },
  life: {
    sleep: (policy?: { idleMs?: number; maxPerPass?: number; sleepAgentTabs?: boolean }) =>
      ipcRenderer.invoke('aster:sleep:run', policy) as Promise<{
        slept: Array<{ id: string; url: string }>
        skipped: Array<{ id: string; reason: string }>
        review: Array<{ id: string; why: string }>
      }>,
    preview: (tabId: number) =>
      ipcRenderer.invoke('aster:preview:get', tabId) as Promise<{ url: string; dataUrl: string; capturedAt: number; width: number } | null>,
    watchCpu: (thresholds?: { percent?: number; sustainedMs?: number; clearMs?: number }) =>
      ipcRenderer.invoke('aster:cpu:watch', thresholds) as Promise<void>
  },
  /** The scheduled-tasks page. The spec is parsed in the renderer; main validates it again before storing. */
  scheduled: {
    list: () => ipcRenderer.invoke('aster:scheduled:list') as Promise<ScheduledTaskRow[]>,
    add: (request: { spec: ScheduledSpec }) =>
      ipcRenderer.invoke('aster:scheduled:add', request) as Promise<{ id: string; nextAt: number | null } | null>,
    remove: (id: string) => ipcRenderer.invoke('aster:scheduled:remove', id) as Promise<boolean>,
    set: (request: { id: string; enabled: boolean }) =>
      ipcRenderer.invoke('aster:scheduled:set', request) as Promise<boolean>
  },
  /** Repeatable tasks: a saved prompt with an optional schedule. */
  repeatable: {
    list: () => ipcRenderer.invoke('aster:repeatable:list') as Promise<RepeatableTaskRow[]>,
    save: (request: RepeatableTaskInput) =>
      ipcRenderer.invoke('aster:repeatable:save', request) as Promise<RepeatableTaskRow | null>,
    remove: (id: string) => ipcRenderer.invoke('aster:repeatable:remove', id) as Promise<boolean>,
    set: (request: { id: string; enabled: boolean }) =>
      ipcRenderer.invoke('aster:repeatable:set', request) as Promise<boolean>,
    run: (id: string) =>
      ipcRenderer.invoke('aster:repeatable:run', id) as Promise<{ accepted: boolean } | null>
  },
  /** The one write the language picker needs; `markFirstRunDone` has the same shape for the same reason. */
  language: {
    set: (language: 'system' | 'zh-CN' | 'en') => ipcRenderer.invoke('aster:settings:language', language) as Promise<string>
  },
  firstRun: {
    /** Called once, by the wizard, when it has been answered or declined. */
    done: () => ipcRenderer.invoke('aster:firstrun:done') as Promise<boolean>
  },
  settings: {
    get: () => ipcRenderer.invoke('aster:settings:get') as Promise<PublicSettings>,
    saveProvider: (provider: ProviderConfig) =>
      ipcRenderer.invoke('aster:settings:saveProvider', provider) as Promise<PublicSettings>,
    /** Which engine/model does sub-agent, background and translation work; empty means follow. */
    writeAgentModels: (patch: Partial<AgentModelsSettings>) =>
      ipcRenderer.invoke('aster:settings:agentModels', patch) as Promise<AgentModelsSettings | null>,
    /** Whether a finished run teaches site notes. */
    writeSiteLearning: (on: boolean) =>
      ipcRenderer.invoke('aster:settings:siteLearning', on) as Promise<boolean>,
    /** The five keys the settings surface owns in P0; the rest arrive with their own batches. */
    read: () => ipcRenderer.invoke('aster:settings:read') as Promise<AppearanceSettings>,
    write: (patch: Partial<AppearanceSettings>) => ipcRenderer.invoke('aster:settings:write', patch) as Promise<AppearanceSettings>,
    /** The market URL and the sites whose selection bar is off. */
    skills: () => ipcRenderer.invoke('aster:settings:skills') as Promise<SkillSettings>,
    writeSkills: (patch: Partial<SkillSettings>) =>
      ipcRenderer.invoke('aster:settings:skillsWrite', patch) as Promise<SkillSettings>,
    /** Reset-to-defaults: the table of resettable keys/defaults, and the one-key / one-page writes. */
    resetTable: () => ipcRenderer.invoke('aster:settings:resetTable') as Promise<SettingsResetTable>,
    resetKey: (key: string) => ipcRenderer.invoke('aster:settings:resetKey', key) as Promise<SettingsResetResult | null>,
    resetPage: (page: string) => ipcRenderer.invoke('aster:settings:resetPage', page) as Promise<SettingsResetResult | null>
  },
  /** Backup & Restore: export the whitelisted 34 settings, preview/apply an import, undo it. */
  settingsBackup: {
    export: () => ipcRenderer.invoke('aster:settings-backup:export') as Promise<SettingsBackupExportResult>,
    preview: () => ipcRenderer.invoke('aster:settings-backup:preview') as Promise<SettingsBackupPreviewResult>,
    apply: () => ipcRenderer.invoke('aster:settings-backup:apply') as Promise<SettingsBackupApplyResult>,
    undo: () => ipcRenderer.invoke('aster:settings-backup:undo') as Promise<SettingsBackupUndoResult>
  },
  /** Settings › Agent › Web search. Keys are write-only: the state says whether one is stored. */
  search: {
    state: () => ipcRenderer.invoke('aster:search:state') as Promise<SearchState | null>,
    setProvider: (provider: SearchProviderId) =>
      ipcRenderer.invoke('aster:search:setProvider', provider) as Promise<SearchState | null>,
    connect: (provider: SearchProviderId, key: string) =>
      ipcRenderer.invoke('aster:search:connect', { provider, key }) as Promise<SearchState | null>,
    disconnect: (provider: SearchProviderId) =>
      ipcRenderer.invoke('aster:search:disconnect', provider) as Promise<SearchState | null>
  },
  /**
   * The action table, and the one event the keyboard layer fires.
   *
   * Main owns the accelerators (a key has to be claimed before a page can swallow it), the renderer
   * owns what an action does (the store already knows how to create, close and switch tabs). So main
   * sends an id and the renderer decides - a channel per action would duplicate the table.
   */
  actions: {
    onInvoke: (listener: (id: ActionId) => void) => {
      const wrapped = (_event: unknown, id: ActionId) => listener(id)
      ipcRenderer.on('aster:action', wrapped)
      return () => ipcRenderer.removeListener('aster:action', wrapped)
    }
  },
  /**
   * The sidebar toolbar's pins, in display order.
   *
   * Every call answers with the list that is now on disk. A pin this build does not know, one of the
   * two fixed buttons, a duplicate and a list past the limit are all dropped by main, so the bar can
   * draw the answer without re-deciding any of it.
   */
  toolbar: {
    list: () => ipcRenderer.invoke('aster:toolbar:list') as Promise<string[]>,
    pin: (id: string) => ipcRenderer.invoke('aster:toolbar:pin', id) as Promise<string[]>,
    unpin: (id: string) => ipcRenderer.invoke('aster:toolbar:unpin', id) as Promise<string[]>,
    reorder: (ids: string[]) => ipcRenderer.invoke('aster:toolbar:reorder', ids) as Promise<string[]>
  },
  /**
   * Zoom steps and resets. The arithmetic stays in main (it is tested there); this surface only
   * says which way, and receives the level that was actually applied.
   */
  zoom: {
    step: (direction: 1 | -1) => ipcRenderer.invoke('aster:zoom:step', direction) as Promise<number>,
    reset: () => ipcRenderer.invoke('aster:zoom:reset') as Promise<number>
  },
  /** Print, view-source and devtools share one channel; the command name says which. */
  /** Bookmarks: a store in main, a page served by the aster:// protocol. */
  /** The download list lives in main; this surface only reads it and opens the page. */
  /**
   * Spaces and fixed tabs. `remember` is how a space keeps its tabs: switching away saves the
   * current list, switching back asks for it.
   */
  /** What the browser does, rather than how it looks. */
  /** How the network is reached. Main validates and applies; this surface only reads and writes. */
  proxy: {
    read: () => ipcRenderer.invoke('aster:proxy:read'),
    write: (patch: Record<string, unknown>) => ipcRenderer.invoke('aster:proxy:write', patch)
  },
  behaviour: {
    read: () => ipcRenderer.invoke('aster:behaviour:read'),
    write: (patch: Record<string, unknown>) => ipcRenderer.invoke('aster:behaviour:write', patch)
  },
  logs: {
    recent: () => ipcRenderer.invoke('aster:logs:recent') as Promise<{ path: string; lines: string[] }>
  },
  /** The route table: which urls go somewhere other than the page view. */
  routes: {
    list: () => ipcRenderer.invoke('aster:routes:list'),
    // The answer is a verdict, not the new list: a rule that cannot match is refused here and the reason
    // travels back with it, because the caller that added it is the only one who can still fix it.
    add: (rule: RouteRuleInput): Promise<RouteAddResult> => ipcRenderer.invoke('aster:routes:add', rule),
    remove: (pattern: string) => ipcRenderer.invoke('aster:routes:remove', pattern),
    resolve: (url: string) => ipcRenderer.invoke('aster:routes:resolve', url)
  },
  spaces: {
    state: () => ipcRenderer.invoke('aster:spaces:state'),
    create: (name: string, colour: string) => ipcRenderer.invoke('aster:spaces:create', name, colour),
    rename: (id: string, name: string) => ipcRenderer.invoke('aster:spaces:rename', id, name),
    remove: (id: string) => ipcRenderer.invoke('aster:spaces:remove', id) as Promise<boolean>,
    activate: (id: string) => ipcRenderer.invoke('aster:spaces:activate', id),
    remember: (id: string, urls: string[], activeIndex: number) =>
      ipcRenderer.invoke('aster:spaces:remember', id, urls, activeIndex),
    setProfile: (id: string, profileId: string) => ipcRenderer.invoke('aster:spaces:setProfile', id, profileId)
  },
  /** Profiles: each holds its own sign-ins, history and bookmarks. Default always exists. */
  profiles: {
    state: () => ipcRenderer.invoke('aster:profiles:state'),
    create: (name: string) => ipcRenderer.invoke('aster:profiles:create', name),
    rename: (id: string, name: string) => ipcRenderer.invoke('aster:profiles:rename', id, name),
    remove: (id: string) => ipcRenderer.invoke('aster:profiles:remove', id)
  },
  /**
   * Remote access (Settings › Remote access). The key is fetched only by Show and Copy; the state
   * carries whether one exists, never the value, so a renderer that reads the state by accident
   * does not put the key on screen.
   */
  remote: {
    state: () => ipcRenderer.invoke('aster:remote:state') as Promise<RemoteState | null>,
    token: () => ipcRenderer.invoke('aster:remote:token') as Promise<string | null>,
    keyToken: (id: string) => ipcRenderer.invoke('aster:remote:keyToken', id) as Promise<string | null>,
    addKey: (name: string) => ipcRenderer.invoke('aster:remote:addKey', name) as Promise<NewRemoteKey | null>,
    revokeKey: (id: string) => ipcRenderer.invoke('aster:remote:revokeKey', id) as Promise<RemoteState | null>,
    renameKey: (id: string, name: string) =>
      ipcRenderer.invoke('aster:remote:renameKey', id, name) as Promise<RemoteState | null>,
    dismissNewIp: (id: string) => ipcRenderer.invoke('aster:remote:dismissNewIp', id) as Promise<RemoteState | null>,
    turnOn: (profileId: string) => ipcRenderer.invoke('aster:remote:turnOn', profileId) as Promise<RemoteState | null>,
    turnOff: () => ipcRenderer.invoke('aster:remote:turnOff') as Promise<RemoteState | null>,
    setProfile: (profileId: string) =>
      ipcRenderer.invoke('aster:remote:setProfile', profileId) as Promise<RemoteState | null>,
    rotateKey: () => ipcRenderer.invoke('aster:remote:rotateKey') as Promise<RemoteState | null>,
    disconnectAll: () => ipcRenderer.invoke('aster:remote:disconnectAll') as Promise<RemoteState | null>,
    setTunnel: (patch: { tunnel?: unknown; hostname?: unknown; token?: unknown }) =>
      ipcRenderer.invoke('aster:remote:setTunnel', patch) as Promise<RemoteState | null>,
    setAutoOff: (hours: number) => ipcRenderer.invoke('aster:remote:setAutoOff', hours) as Promise<RemoteState | null>,
    retry: () => ipcRenderer.invoke('aster:remote:retry') as Promise<RemoteState | null>
  },
  pins: {
    list: () => ipcRenderer.invoke('aster:pins:list') as Promise<Array<{ id: string; url: string; title: string }>>,
    add: (url: string, title: string) => ipcRenderer.invoke('aster:pins:add', url, title),
    remove: (id: string) => ipcRenderer.invoke('aster:pins:remove', id) as Promise<boolean>
  },
  /** What the browser did, in order. Read-only apart from clearing it. */
  /** Whether a tab is signed in, with the evidence it was decided on. */
  login: {
    /**
     * The verdict for one tab, or null when there is no such tab.
     *
     * Spelled as the module's own shape would be, if it were importable from here - the values are
     * serialisable, and a hand-written shape is what stops a rename from being a compile error.
     */
    state: (tabId?: number) =>
      ipcRenderer.invoke('aster:login:state', tabId) as Promise<{
        state: string
        evidence: Array<{ name: string; domain: string; expired: boolean }>
      } | null>
  },
  signins: {
    list: () => ipcRenderer.invoke('aster:signins:list') as Promise<SignInRow[]>,
    check: (site?: string) => ipcRenderer.invoke('aster:signins:check', site) as Promise<SignInRow[]>,
    renew: (site: string) => ipcRenderer.invoke('aster:signins:renew', site) as Promise<SignInRow[]>,
    remove: (site: string) => ipcRenderer.invoke('aster:signins:remove', site) as Promise<SignInRow[]>,
    keepAlive: (site: string, on: boolean) =>
      ipcRenderer.invoke('aster:signins:keepAlive', site, on) as Promise<SignInRow[]>,
    open: (site: string) => ipcRenderer.invoke('aster:signins:open', site) as Promise<boolean>
  },
  activity: {
    /** How the store is doing: whether activity is available, and how far a migration has got. */
    health: () =>
      ipcRenderer.invoke('aster:activity:health') as Promise<{
        ok: boolean
        reason?: string
        migration?: { state: string; done: number; total: number }
      } | null>,
    list: (limit?: number) => ipcRenderer.invoke('aster:activity:list', limit),
    clear: () => ipcRenderer.invoke('aster:activity:clear'),
    open: () => ipcRenderer.invoke('aster:activity:open')
  },
  downloads: {
    list: () => ipcRenderer.invoke('aster:downloads:list') as Promise<DownloadRow[]>,
    open: () => ipcRenderer.invoke('aster:downloads:open') as Promise<TabInfo | null>
  },
  media: {
    list: (tabId?: number) => ipcRenderer.invoke('aster:media:list', tabId) as Promise<MediaItem[]>,
    download: (tabId: number, itemId: string, quality: MediaQuality) =>
      ipcRenderer.invoke('aster:media:download', tabId, itemId, quality) as Promise<MediaDownloadResult>,
    tools: () => ipcRenderer.invoke('aster:media:tools') as Promise<MediaToolsState>
  },
  bookmarks: {
    list: () => ipcRenderer.invoke('aster:bookmarks:list') as Promise<BookmarkEntry[]>,
    query: (text: string) => ipcRenderer.invoke('aster:bookmarks:query', text) as Promise<BookmarkEntry[]>,
    add: (url: string, title: string) =>
      ipcRenderer.invoke('aster:bookmarks:add', url, title) as Promise<BookmarkEntry | null>,
    restore: (bookmark: BookmarkEntry, index: number) =>
      ipcRenderer.invoke('aster:bookmarks:restore', bookmark, index) as Promise<BookmarkEntry | null>,
    remove: (url: string) => ipcRenderer.invoke('aster:bookmarks:remove', url) as Promise<boolean>,
    open: () => ipcRenderer.invoke('aster:bookmarks:open') as Promise<TabInfo | null>
  },
  page: {
    command: (command: 'print' | 'viewSource' | 'devTools') =>
      ipcRenderer.invoke('aster:page:command', command) as Promise<{ ok: boolean; detail: string }>,
    /** The unresponsive dialog's two answers. The dialog itself arrives on the shell event stream. */
    hang: (op: 'wait' | 'stop') =>
      ipcRenderer.invoke('aster:page:hang', op) as Promise<
        | { stopped: true; tabId: number }
        | { stopped: false; reason: 'waiting' | 'not-hanging' | 'already-recovered' }
      >
  },
  permission: {
    respond: (id: string, allowed: boolean, remember: boolean) =>
      ipcRenderer.invoke('aster:permission:respond', id, allowed, remember) as Promise<boolean>,
    list: () => ipcRenderer.invoke('aster:permission:list') as Promise<Array<{ origin: string; action: ConfirmAction; updatedAt: number }>>,
    forget: (origin: string, action: ConfirmAction) =>
      ipcRenderer.invoke('aster:permission:forget', origin, action) as Promise<void>
  },
  siteSearch: {
    /** Reads the given tab (or the active one) and stores what it learns. */
    probe: (tabId?: number) =>
      ipcRenderer.invoke('aster:site-search:probe', tabId) as Promise<
        | { ok: true; host: string; template: { url: string; param: string; source: 'form' | 'opensearch' } }
        | { ok: false; reason: string }
      >,
    list: () =>
      ipcRenderer.invoke('aster:site-search:list') as Promise<
        Array<{ host: string; search: { url: string; param: string; source: 'form' | 'opensearch'; learnedAt: string } }>
      >,
    forget: (host: string) => ipcRenderer.invoke('aster:site-search:forget', host) as Promise<boolean>
  },
  history: {
    list: (options: { query?: string; limit?: number } = {}) =>
      ipcRenderer.invoke('aster:history:list', options) as Promise<HistoryListEntry[]>,
    /**
     * One row per url, ranked. `visitCount` and `visitedAt` (the latest) are what the address bar sorts by.
     *
     * The type is `RankedVisit` imported from the module that produces it, rather than a hand-written shape:
     * the first version of this line guessed `visits` and `lastVisitedAt`, neither of which exists, so every
     * consumer would have read `undefined` and the ordering would have failed with no error anywhere.
     */
    suggest: (options: { query?: string; limit?: number } = {}) =>
      ipcRenderer.invoke('aster:history:suggest', options) as Promise<RankedVisit[]>
  },
  skills: {
    list: () => ipcRenderer.invoke('aster:skills:list') as Promise<SkillListRow[]>,
    read: (name: string) => ipcRenderer.invoke('aster:skills:read', name) as Promise<string>,
    save: (name: string, content: string) =>
      ipcRenderer.invoke('aster:skills:save', { name, content }) as Promise<{ name: string; file: string; updatedAt: number }>,
    remove: (name: string) => ipcRenderer.invoke('aster:skills:delete', name) as Promise<boolean>,
    /** The market as it stands: cached entries, when they were fetched, and why a fetch failed. */
    market: () => ipcRenderer.invoke('aster:skills:market') as Promise<MarketView>,
    marketRefresh: () => ipcRenderer.invoke('aster:skills:marketRefresh') as Promise<MarketView>,
    marketAdd: (id: string) => ipcRenderer.invoke('aster:skills:marketAdd', id) as Promise<MarketMutation>,
    marketUpdate: (id: string, force: boolean) =>
      ipcRenderer.invoke('aster:skills:marketUpdate', id, force) as Promise<MarketMutation>,
    /** The offers; asking re-reads the evidence, so a fresh reply is visible without an app restart. */
    suggestions: () => ipcRenderer.invoke('aster:skills:suggestions') as Promise<SkillSuggestionsView>,
    dismissSuggestion: (id: string) =>
      ipcRenderer.invoke('aster:skills:suggestionDismiss', id) as Promise<SkillSuggestionsView | null>,
    markOffered: (id: string) =>
      ipcRenderer.invoke('aster:skills:suggestionOffered', id) as Promise<SkillSuggestionsView | null>,
    saveFromChat: (input: { offerId?: string; chatId: string; schedule?: SkillSchedule }) =>
      ipcRenderer.invoke('aster:skills:saveFromChat', input) as Promise<AgentState | null>,
    /** Write a skill for an offer without a chat: the background writer reads its evidence itself. */
    offer: (input: SkillOfferRequest) => ipcRenderer.invoke('aster:skills:offer', input) as Promise<SkillOfferResult>,
    /** What the agent has learned about sites, from the skills folder and the learning counter beside it. */
    lessons: () => ipcRenderer.invoke('aster:skills:lessons') as Promise<SiteLessonRow[]>,
    /** Open the skills folder in the system file manager. Empty string means it opened. */
    reveal: () => ipcRenderer.invoke('aster:skills:reveal') as Promise<string>,
    answerSkill: (input: { messageId: string; answer: string }) =>
      ipcRenderer.invoke('aster:skills:answer', input) as Promise<AgentState | null>,
    editSkill: (input: { messageId: string; content: string }) =>
      ipcRenderer.invoke('aster:skills:edit', input) as Promise<AgentState | null>,
    undoSkill: (messageId: string) => ipcRenderer.invoke('aster:skills:undo', messageId) as Promise<AgentState | null>
  },
  /** The recorder: start/stop/cancel/state. Saving is the separate `skills.save` above. */
  skill: {
    record: (request: { op: 'start' | 'stop' | 'cancel' | 'state' }) =>
      ipcRenderer.invoke('aster:skill:record', request) as Promise<{ recording: boolean; steps: unknown[] }>,
    /** Start a recording, or stop the one open (the menu's one row); the panel shows the review. */
    toggle: () =>
      ipcRenderer.invoke('aster:skills:record') as Promise<{ recording: boolean; steps: unknown[] }>
  },
  /**
   * Test-only hooks. False unless the app was started with ASTER_TEST_HOOKS=1, and read here in the
   * preload so the renderer cannot turn them on for itself. It exists to reach failure paths that no
   * ordinary click can produce - a take-over of a tab that is already gone - without shipping a
   * debug button to users.
   */
  testHooks: process.env.ASTER_TEST_HOOKS === '1',
  debugTakeOver: (id: number) =>
    ipcRenderer.invoke('aster:tabs:debugTakeOver', id) as Promise<TabInfo>,
  onEvent: (listener: (event: EventMessage) => void) => {
    const wrapped = (_event: unknown, value: EventMessage) => listener(value)
    ipcRenderer.on('aster:event', wrapped)
    return () => ipcRenderer.removeListener('aster:event', wrapped)
  }
}

export type AsterApi = typeof api
export type { AgentMessage }

contextBridge.exposeInMainWorld('aster', api)
