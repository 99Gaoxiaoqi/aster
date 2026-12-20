
import type {
  AdblockReport,
  AgentModelsSettings,
  AgentState,
  AsterEvent,
  ChatSummary,
  McpState,
  ConfirmAction,
  CreateTabOptions,
  PromptRequest,
  ProviderConfig,
  Rect,
  TabGroupInfo,
  TabInfo,
  AppearanceSettings
} from '../../shared/types'
import type { ActionId, AppAction, Bilingual } from '../../shared/actions'
import type { BookmarkEntry, DownloadRow, MarketMutation, PublicSettings, RepeatableTaskInput, RepeatableTaskRow, ScheduledSpec, ScheduledTaskRow, SettingsResetResult, SettingsResetTable, SkillListRow, SkillSettings } from '../../shared/ipc'
import type { MediaDownloadResult, MediaItem, MediaQuality, MediaToolsState } from '../../shared/media'
import type { MarketView } from '../../shared/skill-market'
import type { OrganizeApplied, OrganizeResult } from '../../shared/tab-organize'
import type { SkillSuggestionsView } from '../../shared/skill-suggestions'
import type { SkillOfferRequest, SkillOfferResult } from '../../shared/skill-offer'
import type { SkillSchedule } from '../../shared/skill-file'
import type { SiteLessonRow } from '../../shared/ipc'
import type { ExtensionState } from '../../shared/extensions'
import type { DropTarget } from '../../shared/tab-drag'
import type { WindowKind } from '../../shared/window-model'
import type { SiteTrust } from '../../shared/site-info'
import type {
  ImportPreview,
  ImportRequest,
  ImportRunAnswer,
  ImportSourceInfo
} from '../../shared/import'
import type { SearchProviderId, SearchState } from '../../shared/search'
import type {
  SettingsBackupApplyResult,
  SettingsBackupExportResult,
  SettingsBackupPreviewResult,
  SettingsBackupUndoResult
} from '../../shared/settings-backup'
import type { NewRemoteKey, RemoteState } from '../../shared/remote'
import type { SignInRow } from '../../shared/signins'

/**
 * The renderer's settings shape now comes from the IPC contract, which is also what preload is meant to use.
 *
 * It is re-exported here rather than imported at each call site: this bridge used to own one of three copies of
 * the same fact (`preload`'s hand-written interface, this derived type, and the store's real return), and the
 * hand-written one was missing `language` and `firstRunDone`. One definition, one place to be wrong.
 */
export type { PublicSettings } from '../../shared/ipc'

export type ShellEvent = AsterEvent

export interface AsterApi {
  auth: {
    answer: (id: string, username?: string, password?: string) => Promise<boolean>
  }
  window: {
    minimize: () => Promise<void>
    maximize: () => Promise<boolean>
    /** Toggles full screen; resolves to the state it asked for. */
    fullscreen: () => Promise<boolean>
    close: () => Promise<void>
    isMaximized: () => Promise<boolean>
    /** A new regular window (Ctrl+N). */
    new: () => Promise<boolean>
    /** Which kind of window this renderer is in. */
    kind: () => Promise<WindowKind>
    /** Quit from a deliberate choice (the palette's row): no hold, as the menu's Quit is. */
    quit: () => Promise<void>
  }
  little: {
    moveToAster: () => Promise<boolean>
  }
  tabs: {
    list: () => Promise<TabInfo[]>
    create: (options?: CreateTabOptions) => Promise<TabInfo>
    activate: (id: number) => Promise<unknown>
    close: (id: number) => Promise<unknown>
    /** Replace the window's user tabs with these urls, in the profile now on screen. */
    reopen: (urls: string[], activeIndex: number) => Promise<unknown>
    navigate: (id: number | undefined, input: string) => Promise<unknown>
    back: (id?: number) => Promise<unknown>
    forward: (id?: number) => Promise<unknown>
    reload: (id?: number) => Promise<unknown>
    stop: (id?: number) => Promise<unknown>
    /** Take an agent-opened page over from the agent: the agent can no longer drive it. */
    translatePage: (id?: number) => Promise<boolean>
    translateOriginal: (id?: number) => Promise<boolean>
    translateSite: (id?: number) => Promise<boolean>
    reader: (id?: number) => Promise<boolean>
    createPrivate: () => Promise<TabInfo | null>
    setMuted: (id: number, muted: boolean) => Promise<TabInfo | null>
    /** Every tab but the active one, with what can be reopened: the undo is `tabs:reopen`. */
    closeOthers: () => Promise<{ closed: number; restorable: Array<{ url: string; title: string }> }>
    peek: (id: number) => Promise<{ tabId: number; dataUrl: string } | null>
    setSplit: (id: number | null) => Promise<number | null>
    splitId: () => Promise<number | null>
    takeOver: (id: number) => Promise<TabInfo>
    /** Give a page back to the agent after a take-over. */
    handBack: (id: number) => Promise<TabInfo>
    /** One drag, applied atomically: pinned/group membership and the row to insert before. */
    move: (id: number, target: DropTarget) => Promise<boolean>
    setPinned: (id: number, pinned: boolean) => Promise<TabInfo | null>
  }
  /**
   * Organising by purpose. The page asks for a proposal, then applies **that** one: `apply` takes no
   * argument because the proposal being applied is the one main made and still holds.
   */
  organize: {
    suggest: () => Promise<OrganizeResult>
    apply: () => Promise<OrganizeApplied>
    undo: () => Promise<{ ok: boolean; restored: number }>
  },
  groups: {
    list: () => Promise<TabGroupInfo[]>
    create: (name: string, color: string) => Promise<TabGroupInfo | null>
    rename: (id: string, name: string) => Promise<TabGroupInfo[]>
    setColor: (id: string, color: string) => Promise<TabGroupInfo[]>
    setCollapsed: (id: string, collapsed: boolean) => Promise<TabGroupInfo[]>
    remove: (id: string) => Promise<TabGroupInfo[]>
  }
  layout: {
    setContentBounds: (bounds: Rect) => Promise<unknown>
    setPageHidden: (hidden: boolean) => Promise<unknown>
  }
  agent: {
    presence: () => Promise<{
      seq: number
      tabs: Record<number, { state: string; holder: string; canStartRound: boolean; label: string }>
    }>
    /** The tabs the last run opened, offered under its reply, or null. */
    runTabs: () => Promise<{ replyId: string; tabIds: number[] } | null>
    closeRunTabs: (replyId: string) => Promise<{ closed: number; restorable: Array<{ url: string; title: string }> }>
    keepRunTabs: (replyId: string) => Promise<boolean>
    prompt: (request: PromptRequest) => Promise<{ accepted?: boolean; queued?: boolean; id?: string }>
    stop: () => Promise<unknown>
    stopSubagent: (input: { callId: string; index: number }) => Promise<boolean>
    /** Switch this conversation's runner; the agent refuses while a reply is running. */
    switchEngine: (input: { engineId: string; model: string; effort?: string | null }) => Promise<AgentState>
    /** Stop the running reply and answer one queued message next. */
    sendNow: (id: string) => Promise<AgentState>
    queueRemove: (id: string) => Promise<AgentState>
    retry: () => Promise<AgentState>
    state: () => Promise<AgentState>
    /** Look again for CLI engines now; the cached answer is discarded first. */
    refreshEngines: () => Promise<AgentState | null>
    chats: () => Promise<ChatSummary[]>
    chatNew: () => Promise<AgentState>
    chatOpen: (id: string) => Promise<AgentState>
    chatRename: (id: string, name: string) => Promise<AgentState>
    chatDelete: (id: string) => Promise<AgentState>
    /** Copy this conversation up to one reply into a new chat; the original is unchanged. */
    chatBranch: (messageId: string, chatId?: string) => Promise<AgentState>
    /** What the configured external MCP servers reported. */
    mcp: {
      states: () => Promise<McpState>
      reload: () => Promise<McpState>
    }
  }
  /** Composer attachments on disk; the draft keeps the path this returns. */
  draftMedia: {
    put: (input: { chatId: string; id: string; mediaType: string; data: string }) => Promise<string>
    read: (chatId: string, path: string) => Promise<{ mediaType: string; data: string } | null>
    clear: (chatId: string) => Promise<boolean>
  }
  app: {
    version: () => Promise<string>
    checkUpdate: (
      feedUrl: string,
      current: string
    ) => Promise<{
      ok: boolean
      current?: string
      text?: string
      reason?: string
      verdict?: { kind: string; feed: { version: string; url: string; notes: string } }
    }>
  }
  keybindings: {
    get: () => Promise<{
      table: Array<{ id: string; label: Bilingual; accelerator: string | null; override: string | null }>
      collisions: Array<{ accelerator: string; ids: string[] }>
    }>
    save: (overrides: Record<string, string | null>) => Promise<{ saved: boolean; reason?: string; problems: Array<{ id: string; reason: string }> }>
  }
  find: {
    start: (text: string, options: { forward: boolean; findNext: boolean }) => Promise<{ started: boolean; reason: string }>
    stop: () => Promise<boolean>
    onResult: (listener: (result: { current: number; total: number }) => void) => () => void
  }
  data: {
    counts: () => Promise<{ history: number; activity: number; cookies: number; cache: number }>
    clear: (kinds: string[]) => Promise<{ cleared: string[]; unknown: string[] }>
    undoClear: (kind: 'downloads' | 'activity') => Promise<boolean>
  }
  import: {
    sources: () => Promise<ImportSourceInfo[]>
    preview: (choice: { sourceId: string; profileDir: string }) => Promise<
      { counts: ImportPreview['counts']; problems: string[] } | null
    >
    run: (request: ImportRequest) => Promise<ImportRunAnswer>
  },
  firstRun: {
    done: () => Promise<boolean>
  },
  settings: {
    get: () => Promise<PublicSettings>
    saveProvider: (provider: ProviderConfig) => Promise<PublicSettings>
    /** Which engine/model does sub-agent, background and translation work; empty means follow. */
    writeAgentModels: (patch: Partial<AgentModelsSettings>) => Promise<AgentModelsSettings | null>
    /** Whether a finished run teaches the notes its sites' skills carry. */
    writeSiteLearning: (on: boolean) => Promise<boolean>
    /** The appearance keys the settings surface owns; read/write are the whole contract. */
    read: () => Promise<AppearanceSettings>
    write: (patch: Partial<AppearanceSettings>) => Promise<AppearanceSettings>
    skills: () => Promise<SkillSettings>
    writeSkills: (patch: Partial<SkillSettings>) => Promise<SkillSettings>
    /** Reset-to-defaults: the resettable table, and the one-key / one-page writes. */
    resetTable: () => Promise<SettingsResetTable>
    resetKey: (key: string) => Promise<SettingsResetResult | null>
    resetPage: (page: string) => Promise<SettingsResetResult | null>
  }
  /** Backup & Restore: export the whitelisted 34 settings, preview/apply an import, undo it. */
  settingsBackup: {
    export: () => Promise<SettingsBackupExportResult>
    preview: () => Promise<SettingsBackupPreviewResult>
    apply: () => Promise<SettingsBackupApplyResult>
    undo: () => Promise<SettingsBackupUndoResult>
  }
  /** Settings › Agent › Web search. Keys are write-only: the state says whether one is stored. */
  search: {
    state: () => Promise<SearchState | null>
    setProvider: (provider: SearchProviderId) => Promise<SearchState | null>
    connect: (provider: SearchProviderId, key: string) => Promise<SearchState | null>
    disconnect: (provider: SearchProviderId) => Promise<SearchState | null>
  }
  /**
   * The action table and the one event the keyboard layer fires.
   *
   * Declared here as well as in the preload on purpose: the renderer cannot import from
   * src/preload, so this is the only place its shape is checked. A member missing here is a
   * compile error at the call site instead of an undefined at runtime.
   */
  actions: {
    list: () => Promise<AppAction[]>
    onInvoke: (listener: (id: ActionId) => void) => () => void
  }
  zoom: {
    step: (direction: 1 | -1) => Promise<number>
    reset: () => Promise<number>
  }
  proxy: {
    read: () => Promise<unknown>
    write: (patch: Record<string, unknown>) => Promise<unknown>
  }
  behaviour: {
    read: () => Promise<unknown>
    write: (patch: Record<string, unknown>) => Promise<unknown>
  }
  logs: {
    recent: () => Promise<{ path: string; lines: string[] }>
  }
  routes: {
    list: () => Promise<unknown>
    add: (rule: { readonly pattern: string; readonly kind: 'external' | 'rewrite'; readonly target?: string }) => Promise<unknown>
    remove: (pattern: string) => Promise<unknown>
    resolve: (url: string) => Promise<unknown>
  }
  spaces: {
    state: () => Promise<unknown>
    create: (name: string, colour: string) => Promise<unknown>
    rename: (id: string, name: string) => Promise<unknown>
    remove: (id: string) => Promise<boolean>
    activate: (id: string) => Promise<unknown>
    remember: (id: string, urls: string[], activeIndex: number) => Promise<unknown>
    setProfile: (id: string, profileId: string) => Promise<unknown>
  }
  profiles: {
    state: () => Promise<{
      profiles: Array<{ id: string; name: string; createdAt: number; spaceCount: number }>
      defaultProfileId: string
    }>
    create: (name: string) => Promise<{ id: string; name: string; createdAt: number } | null>
    rename: (id: string, name: string) => Promise<{ id: string; name: string; createdAt: number } | null>
    remove: (id: string) => Promise<{ ok: boolean; reason?: string }>
  }
  /** Remote access (Settings › Remote access). The key is fetched only on Show and Copy. */
  remote: {
    state: () => Promise<RemoteState | null>
    token: () => Promise<string | null>
    keyToken: (id: string) => Promise<string | null>
    addKey: (name: string) => Promise<NewRemoteKey | null>
    revokeKey: (id: string) => Promise<RemoteState | null>
    renameKey: (id: string, name: string) => Promise<RemoteState | null>
    dismissNewIp: (id: string) => Promise<RemoteState | null>
    turnOn: (profileId: string) => Promise<RemoteState | null>
    turnOff: () => Promise<RemoteState | null>
    setProfile: (profileId: string) => Promise<RemoteState | null>
    rotateKey: () => Promise<RemoteState | null>
    disconnectAll: () => Promise<RemoteState | null>
    setTunnel: (patch: { tunnel?: unknown; hostname?: unknown; token?: unknown }) => Promise<RemoteState | null>
    setAutoOff: (hours: number) => Promise<RemoteState | null>
    retry: () => Promise<RemoteState | null>
  }
  pins: {
    add: (url: string, title: string) => Promise<unknown>
    remove: (id: string) => Promise<boolean>
  }
  login: {
    state: (tabId?: number) => Promise<{
      state: string
      evidence: Array<{ name: string; domain: string; expired: boolean }>
    } | null>
  }
  signins: {
    list: () => Promise<SignInRow[]>
    check: (site?: string) => Promise<SignInRow[]>
    renew: (site: string) => Promise<SignInRow[]>
    remove: (site: string) => Promise<SignInRow[]>
    keepAlive: (site: string, on: boolean) => Promise<SignInRow[]>
    open: (site: string) => Promise<boolean>
  },
  activity: {
    health: () => Promise<{
      ok: boolean
      reason?: string
      migration?: { state: string; done: number; total: number }
    } | null>
    list: (limit?: number) => Promise<unknown>
    clear: () => Promise<unknown>
    open: () => Promise<unknown>
  }
  downloads: {
    list: () => Promise<DownloadRow[]>
    open: () => Promise<unknown>
  }
  media: {
    list: (tabId?: number) => Promise<MediaItem[]>
    download: (tabId: number, itemId: string, quality: MediaQuality) => Promise<MediaDownloadResult>
    tools: () => Promise<MediaToolsState>
  }
  bookmarks: {
    list: () => Promise<BookmarkEntry[]>
    query: (text: string) => Promise<BookmarkEntry[]>
    add: (url: string, title: string) => Promise<BookmarkEntry | null>
    restore: (bookmark: BookmarkEntry, index: number) => Promise<BookmarkEntry | null>
    remove: (url: string) => Promise<boolean>
    open: () => Promise<unknown>
  }
  page: {
    command: (command: 'print' | 'viewSource' | 'devTools') => Promise<{ ok: boolean; detail: string }>
    hang: (op: 'wait' | 'stop') => Promise<
      | { stopped: true; tabId: number }
      | { stopped: false; reason: 'waiting' | 'not-hanging' | 'already-recovered' }
    >
  }
  /**
   * Sidebar toolbar: which actions are pinned, in display order.
   *
   * Required now that main answers on these channels. It was optional while the channel did not exist,
   * which made "the bridge is missing" a runtime `undefined` the bar silently degraded on; a type error
   * is the better place to learn that the two halves disagree. Every call answers with the list that is
   * now on disk, including anything main refused, so the bar draws the answer rather than the request.
   */
  toolbar: {
    list: () => Promise<string[]>
    pin: (id: string) => Promise<string[]>
    unpin: (id: string) => Promise<string[]>
    reorder: (ids: string[]) => Promise<string[]>
  }
  /**
   * Adblock settings. Optional until the engine's owner lands the preload surface; the block renders
   * and reports "尚未读到当前设置" rather than pretending the switch saved.
   */
  /** The blocker: required now that main answers on these channels. */
  defaultBrowser: {
    status: () => Promise<{ answer: 'yes' | 'no' | 'unknown'; detail: string }>
    open: () => Promise<{ opened: boolean }>
  }
  extensions: {
    state: () => Promise<ExtensionState>
    setEnabled: (id: string, enabled: boolean) => Promise<ExtensionState>
    setPinned: (id: string, pinned: boolean) => Promise<ExtensionState>
    remove: (id: string) => Promise<ExtensionState>
    loadUnpacked: () => Promise<ExtensionState>
    installFile: () => Promise<ExtensionState>
    reload: (id: string) => Promise<ExtensionState>
    openOptions: (id: string) => Promise<unknown>
    answerPrompt: (id: string, allowed: boolean) => Promise<ExtensionState>
    /** Test-hook channel: main refuses it unless ASTER_TEST_HOOKS=1. */
    debugLoadFolder: (folder: string) => Promise<ExtensionState>
    /** The toolbar strip's extension buttons: the tab they act on, and the pinned ids. */
    toolbar: () => Promise<{ tabId: number; pinned: string[]; partition: string | null }>
  }
  adblock: {
    state: () => Promise<AdblockReport>
    setEnabled: (enabled: boolean) => Promise<AdblockReport>
    addRule: (rule: string) => Promise<AdblockReport>
    removeRule: (rule: string) => Promise<AdblockReport>
    setSiteAllowed: (site: string, allowed: boolean) => Promise<AdblockReport>
    setList: (id: string, enabled: boolean) => Promise<AdblockReport>
    refreshLists: () => Promise<AdblockReport>
  }
  permission: {
    respond: (id: string, allowed: boolean, remember: boolean) => Promise<boolean>
    list: () => Promise<Array<{ origin: string; action: ConfirmAction; updatedAt: number }>>
    forget: (origin: string, action: ConfirmAction) => Promise<void>
  }
  siteSearch: {
    probe: (tabId?: number) => Promise<
      | { ok: true; host: string; template: { url: string; param: string; source: 'form' | 'opensearch' } }
      | { ok: false; reason: string }
    >
    list: () => Promise<
      Array<{ host: string; search: { url: string; param: string; source: 'form' | 'opensearch'; learnedAt: string } }>
    >
    forget: (host: string) => Promise<boolean>
  },
  history: {
    list: (options?: { query?: string; limit?: number }) => Promise<Array<{ id: string | null; title: string; url: string; visitedAt: number }>>
    /** One row per url, ranked. The typed shape here is a mirror of `RankedVisit`, which the bridge cannot
     * import: this file describes the wire, and the main process owns the value. */
    suggest: (options?: { query?: string; limit?: number }) =>
      Promise<Array<{ url: string; title: string; visitCount: number; visitedAt: number; firstVisitedAt: number }>>
  }
  /**
   * Engine suggestions for the address bar.
   *
   * The name follows what the preload actually exposes (`suggest.query`), not what I first guessed
   * (`search.suggest`). A hand-written shape that does not match the wire is the failure this bridge has
   * already been bitten by once: the type said one thing, the object had another, and every consumer silently
   * read `undefined`. Optional, because a renderer must not pretend a promise the main process cannot keep.
   */
  suggest?: {
    query: (text: string) => Promise<string[]>
  }
  /**
   * The UI language. Returns the value the store actually wrote, which is not always the value it was given:
   * an unrecognised code falls back to `system`, and the picker must show what is in effect rather than what
   * was asked for.
   */
  language: {
    set: (language: 'system' | 'zh-CN' | 'en') => Promise<string>
  }
  /**
   * Sleeping idle tabs, a page thumbnail, and the CPU alarm - the three the L8 modules decide and main carries out.
   *
   * Mirrored by hand from `src/preload/index.ts`: the renderer cannot import the preload, and a shape that drifts here
   * compiles and then answers `undefined` at runtime.
   */
  life: {
    sleep: (policy?: { idleMs?: number; maxPerPass?: number; sleepAgentTabs?: boolean }) => Promise<{
      slept: Array<{ id: string; url: string }>
      skipped: Array<{ id: string; reason: string }>
      review: Array<{ id: string; why: string }>
    }>
    preview: (tabId: number) => Promise<{ url: string; dataUrl: string; capturedAt: number; width: number } | null>
    watchCpu: (thresholds?: { percent?: number; sustainedMs?: number; clearMs?: number }) => Promise<void>
  }
  /** The scheduled-tasks page; shapes come from the IPC contract, which the preload also reads. */
  scheduled: {
    list: () => Promise<ScheduledTaskRow[]>
    add: (request: { spec: ScheduledSpec }) => Promise<{ id: string; nextAt: number | null } | null>
    remove: (id: string) => Promise<boolean>
    set: (request: { id: string; enabled: boolean }) => Promise<boolean>
  }
  /** Repeatable tasks: saved prompts that can run on a schedule or by hand. */
  repeatable: {
    list: () => Promise<RepeatableTaskRow[]>
    save: (request: RepeatableTaskInput) => Promise<RepeatableTaskRow | null>
    remove: (id: string) => Promise<boolean>
    set: (request: { id: string; enabled: boolean }) => Promise<boolean>
    run: (id: string) => Promise<{ accepted: boolean } | null>
  }
  skills: {
    list: () => Promise<SkillListRow[]>
    read: (name: string) => Promise<string>
    save: (name: string, content: string) => Promise<{ name: string; file: string; updatedAt: number }>
    remove: (name: string) => Promise<boolean>
    market: () => Promise<MarketView>
    marketRefresh: () => Promise<MarketView>
    marketAdd: (id: string) => Promise<MarketMutation>
    marketUpdate: (id: string, force: boolean) => Promise<MarketMutation>
    suggestions: () => Promise<SkillSuggestionsView>
    dismissSuggestion: (id: string) => Promise<SkillSuggestionsView | null>
    markOffered: (id: string) => Promise<SkillSuggestionsView | null>
    saveFromChat: (input: { offerId?: string; chatId: string; schedule?: SkillSchedule }) => Promise<AgentState | null>
    offer: (input: SkillOfferRequest) => Promise<SkillOfferResult>
    lessons: () => Promise<SiteLessonRow[]>
    /** Opens the skills folder; the string is Electron's error, empty when it opened. */
    reveal: () => Promise<string>
    answerSkill: (input: { messageId: string; answer: string }) => Promise<AgentState | null>
    editSkill: (input: { messageId: string; content: string }) => Promise<AgentState | null>
    undoSkill: (messageId: string) => Promise<AgentState | null>
  }
  /** Recording: the session lives in main, and the finished markdown is saved through `skills.save`. */
  skill: {
    record: (request: { op: 'start' | 'stop' | 'cancel' | 'state' }) => Promise<{ recording: boolean; steps: unknown[] }>
    toggle: () => Promise<{ recording: boolean; steps: unknown[] }>
  }
  /**
   * The certificate panel's one question. `null` means the tab has not answered yet - a loading page,
   * or a certificate API this build cannot reach - and it is drawn as "no answer yet", never as safe.
   * The verdict itself is decided in the main process; this only carries it.
   */
  site: {
    trust: (tabId: number) => Promise<SiteTrust>
  }
  onEvent: (listener: (event: ShellEvent) => void) => () => void
  /**
   * True only when the app was started with `ASTER_TEST_HOOKS=1`. Read in the preload from
   * the environment, so the renderer cannot turn it on for itself.
   *
   * Declared required, not optional, and declared here rather than inside `tabs`: an
   * optional declaration that nothing ever fills type-checks and is `undefined` at
   * runtime, which is exactly the seam that produces "the button was there but did
   * nothing". One address, matching the preload's shape.
   */
  testHooks: boolean
  /**
   * Test-only twin of `tabs.takeOver`: same main-side implementation, same error shape,
   * registered only while `ASTER_TEST_HOOKS=1`. It exists so that "a failed take-over
   * shows its error on the row" can be observed rather than argued from code; the
   * renderer must call it through the same handler the real button uses.
   */
  debugTakeOver: (id: number) => Promise<TabInfo>
}

declare global {
  interface Window {
    aster: AsterApi
  }
}

export {}
