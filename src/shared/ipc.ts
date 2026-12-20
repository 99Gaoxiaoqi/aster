/**
 * The IPC contract: one description of every channel, and the only place a wire shape is written.
 *
 * Why this file exists, in one sentence: the same channel used to be described in three places - the string in
 * `preload/index.ts`, a hand-written type in `renderer/bridge.ts`, and the handler in `main/index.ts` - and
 * three descriptions of one fact drift. They already had:
 *
 *   `search.suggest` vs `suggest.query`   the bridge guessed a name the preload never exposed, so the engine
 *                                         suggestions silently returned nothing
 *   `PublicSettings`                      preload hand-wrote a shape missing `language` and `firstRunDone`,
 *                                         both of which the main process returns
 *   `AppSettings`                         preload hand-wrote a second copy of `AppearanceSettings`
 *
 * None of those produced a type error, because each copy was internally consistent. That is the whole
 * argument for a contract: a copy cannot disagree with itself, only with the thing it copied.
 *
 * Scope, deliberately: this starts with the channels added in the last two rounds (suggest / site / sleep /
 * preview / cpu) plus the settings ones, which is where the two recorded failures were. It is not a rewrite of
 * all 111 channels - a contract half-filled with guesses would be worse than none.
 */
import type { SiteTrust } from './site-info'
import type { RepeatableTaskInput, RepeatableTaskRow } from './repeatable-tasks'
export type { RepeatableScheduleSpec, RepeatableTaskInput, RepeatableTaskRow } from './repeatable-tasks'
import type {
  SettingsBackupApplyResult,
  SettingsBackupExportResult,
  SettingsBackupPreviewResult,
  SettingsBackupUndoResult
} from './settings-backup'
export type {
  SettingsBackupApplyResult,
  SettingsBackupChange,
  SettingsBackupExportResult,
  SettingsBackupFileError,
  SettingsBackupPreview,
  SettingsBackupPreviewResult,
  SettingsBackupSkip,
  SettingsBackupSkipReason,
  SettingsBackupUndoResult
} from './settings-backup'
import type { MarketView } from './skill-market'
import type { SkillSuggestionsView } from './skill-suggestions'
import type { SkillOfferRequest, SkillOfferResult } from './skill-offer'
import type { SearchProviderId, SearchState } from './search'
import type { DropTarget } from './tab-drag'
import type { RunTabsOffer } from './agent-run-tabs'
import type { MediaDownloadResult, MediaItem, MediaQuality, MediaToolsState } from './media'
import type { WindowKind } from './window-model'
import type {
  AgentState,
  AppearanceSettings,
  BehaviourSettings,
  ChatSummary,
  CreateTabOptions,
  McpState,
  ProviderConfig,
  ProxySettings,
  Rect,
  Settings,
  TabGroupInfo,
  TabInfo
} from './types'

/**
 * What `aster:settings:get` returns: the settings minus the API key, plus whether a key is stored.
 *
 * Derived, never written out: the key's absence is the one field that must not be guessed, and `hasKey` is a
 * fact only the store knows. Written as `Omit<…>` so a field added to `Settings` appears here automatically
 * instead of being forgotten until someone reads `undefined` in a component.
 */
export type PublicSettings = Omit<Settings, 'provider'> & {
  provider: Omit<ProviderConfig, 'apiKey'> & { hasKey: boolean }
}

/** One row of the resettable table: a schema-backed preference key, its page, its default. */
export interface SettingsResetEntry {
  key: string
  page: string
  /** Whether the settings dialog draws a row for this key; false keys reset with the page only. */
  row: boolean
  value: unknown
}

/** The table the renderer reads: entries plus each page's keys, in table order. */
export interface SettingsResetTable {
  entries: SettingsResetEntry[]
  pages: Record<string, string[]>
}

/** What a reset wrote and the sanitised values the panes should now draw. */
export interface SettingsResetResult {
  reset: string[]
  settings: PublicSettings
  appearance: AppearanceSettings
  behaviour: BehaviourSettings
  proxy: ProxySettings
}

/** Which idle tabs may give their memory back. All optional: the main process owns the defaults. */
export interface SleepPolicy {
  idleMs?: number
  maxPerPass?: number
  sleepAgentTabs?: boolean
}

/** What a sleep pass did, and what it deliberately did not do. */
export interface SleepReport {
  slept: Array<{ id: string; url: string }>
  skipped: Array<{ id: string; reason: string }>
  /** Tabs left alone on purpose, each with its reason - silence here would read as "nothing to sleep". */
  review: Array<{ id: string; why: string }>
}

/** A page's first screen, as a data URL. `null` means nothing has been captured yet, not that capture failed. */
export interface PagePreview {
  url: string
  dataUrl: string
  capturedAt: number
  width: number
}

/** When the CPU alarm should speak. Omitted fields use the main process's defaults. */
export interface CpuThresholds {
  percent?: number
  sustainedMs?: number
  clearMs?: number
}

/**
 * Every channel in scope, as name → call signature.
 *
 * The signature is the wire: parameters as the main process receives them, the return as it resolves on the
 * other side. `preload` and `bridge` derive their member types from this, so a rename is one edit and shows up
 * as a type error rather than as a feature that quietly does nothing.
 *
 * Not listed, on purpose: `aster:selection:act` (the text-selection bar). Its handler does not exist yet, and a
 * contract entry for a channel nobody serves is a promise the code does not keep. It goes in when it is wired.
 */
/** One tab's agent state, as the presence snapshot reports it. */
export interface PresenceTab {
  state: string
  holder: string
  canStartRound: boolean
  label: string
}

/** The snapshot the panel reads: a sequence number so a stale push cannot overwrite a newer one. */
export interface PresenceSnapshot {
  seq: number
  tabs: Record<number, PresenceTab>
}

/** What `aster:agent:stop` reports: whether it stopped, and what the run looked like afterwards. */
export interface StopReport {
  stopped: boolean
  status: 'stopped' | 'nothing-to-stop' | 'gave-up'
  text: string
}

/**
 * A value that may be absent because the browser manager itself is not up.
 *
 * Most tab handlers are `browser?.something()`, and when `browser` is undefined that expression is `undefined` -
 * the handler passes it straight back over IPC. Writing `TabInfo` there would be a cast wearing a declaration's
 * clothes, and the difference shows up at shutdown: a caller that renders `tab.url` on a value it believed could
 * not be absent fails exactly once, in the path nobody tests.
 */
export type Maybe<T> = T | null | undefined

/** What `aster:tabs:peek` returns: a small picture, or nothing when it cannot be captured. */
export interface TabPeek {
  tabId: number
  dataUrl: string
}

/** What `aster:tabs:closeOthers` reports: how many closed, and what can be brought back. */
export interface CloseOthersReport {
  closed: number
  restorable: Array<{ url: string; title: string }>
}

/** One saved bookmark, as the store hands it over. Stored, not derived: `addedAt` is the moment it was saved. */
export interface BookmarkEntry {
  url: string
  title: string
  addedAt: number
  /** Advisory: the title looks like UTF-8 read as GBK. The title itself is stored unchanged. */
  suspectEncoding?: boolean
}

/**
 * The state of one download, declared once.
 *
 * `cancelled` means the person stopped it: the cancel link on the downloads page, or forgetting a row
 * that was still arriving. Nothing else may produce it - a dropped connection, a full disk, a killed
 * process and a timeout are all `interrupted`, because the page offers those a retry and offering a
 * retry for something the person just chose to stop is a lie that invites the wrong click.
 */
export type DownloadState = 'running' | 'done' | 'failed' | 'interrupted' | 'cancelled'

/** One download row. The list lives in main; this is the part the chrome can render. */
export interface DownloadRow {
  id: string
  filename: string
  url: string
  receivedBytes: number
  totalBytes: number
  state: DownloadState
  path: string
  startedAt: number
}

/**
 * One row of the history list, own visits and imported ones in one stream.
 *
 * `id` is null for a visit that exists only in the imported file: the live store cannot delete a row it never
 * wrote, and a synthetic id would make the Remove link claim a deletion that does not happen.
 */
export interface HistoryListEntry {
  id: string | null
  title: string
  url: string
  visitedAt: number
}

/** A time of day on the person's clock, and the three shapes a task may schedule. Mirrors `main/scheduler.ts`. */
export interface ScheduledLocalTime {
  hour: number
  minute: number
}

export type ScheduledSpec =
  | { kind: 'daily'; at: ScheduledLocalTime }
  | { kind: 'weekly'; weekday: number; at: ScheduledLocalTime }
  | { kind: 'once'; at: number }

/** One row of the scheduled-tasks page. `nextAt` is computed on read, so it cannot go stale in the file. */
export interface ScheduledTaskRow {
  id: string
  spec: ScheduledSpec
  lastRunAt: number | null
  nextAt: number | null
  enabled: boolean
}

/** One local skill as every surface reads it: the file facts plus the frontmatter that travels with it. */
// Imported for this file's own use (the IPC map below names it) and re-exported so existing
// importers keep working. export type ... from alone does not create a local binding.
import type { SkillListRow } from './skill-offer'
export type { SkillListRow } from './skill-offer'

/**
 * One site the agent keeps notes about, as the Skills page lists it.
 *
 * `runs` is how many finished runs taught the notes; it lives beside the skills folder rather than in
 * the file, because a note that counted itself would have to be rewritten each time it was read.
 */
export interface SiteLessonRow {
  name: string
  file: string
  host: string
  runs: number
  updatedAt: number
  description: string
}

/** The two settings this batch adds, as one read/write pair. */
export interface SkillSettings {
  skillsMarketUrl: string
  hiddenSelectionSites: string[]
}

/** What adding or updating one market entry reports. `state` is the entry's state afterwards. */
export interface MarketMutation {
  result: {
    ok: boolean
    state: 'added' | 'update' | 'confirm' | 'missing' | 'done'
    name?: string
    reason?: string
  }
  view: MarketView
}

export interface IpcContract {
  'aster:scheduled:list': () => Promise<ScheduledTaskRow[]>
  'aster:scheduled:add': (request: { spec: ScheduledSpec }) => Promise<{ id: string; nextAt: number | null } | null>
  'aster:scheduled:remove': (id: string) => Promise<boolean>
  'aster:scheduled:set': (request: { id: string; enabled: boolean }) => Promise<boolean>
  'aster:repeatable:list': () => Promise<RepeatableTaskRow[]>
  'aster:repeatable:save': (request: RepeatableTaskInput) => Promise<RepeatableTaskRow | null>
  'aster:repeatable:remove': (id: string) => Promise<boolean>
  'aster:repeatable:set': (request: { id: string; enabled: boolean }) => Promise<boolean>
  'aster:repeatable:run': (id: string) => Promise<{ accepted: boolean } | null>
  'aster:skill:record': (request: { op: 'start' | 'stop' | 'cancel' | 'state' }) => Promise<{
    recording: boolean
    steps: unknown[]
  }>
  'aster:page:hang': (op: 'wait' | 'stop') => Promise<
    | { stopped: true; tabId: number }
    | { stopped: false; reason: 'waiting' | 'not-hanging' | 'already-recovered' }
  >
  'aster:history:list': (options?: { query?: string; limit?: number }) => Promise<HistoryListEntry[]>
  'aster:suggest:query': (text: string) => Promise<string[]>
  'aster:site:trust': (tabId: number) => Promise<SiteTrust>
  'aster:sleep:run': (policy?: SleepPolicy) => Promise<SleepReport>
  'aster:preview:get': (tabId: number) => Promise<PagePreview | null>
  'aster:cpu:watch': (thresholds?: CpuThresholds) => Promise<void>
  'aster:settings:get': () => Promise<PublicSettings>
  'aster:settings:resetTable': () => Promise<SettingsResetTable>
  'aster:settings:resetKey': (key: string) => Promise<SettingsResetResult | null>
  'aster:settings:resetPage': (page: string) => Promise<SettingsResetResult | null>
  // Settings backup: export the whitelisted 34 preferences, preview/apply an import file, undo it.
  'aster:settings-backup:export': () => Promise<SettingsBackupExportResult>
  'aster:settings-backup:preview': () => Promise<SettingsBackupPreviewResult>
  'aster:settings-backup:apply': () => Promise<SettingsBackupApplyResult>
  'aster:settings-backup:undo': () => Promise<SettingsBackupUndoResult>
  'aster:logs:recent': () => Promise<{ path: string; lines: string[] }>
  'aster:settings:saveProvider': (provider: ProviderConfig) => Promise<PublicSettings>
  // The sidebar toolbar: which actions are pinned, in display order. Main drops ids this build no
  // longer knows, the two that are always on the bar, duplicates and anything past the limit, and
  // answers with the list that was actually saved - so the answer, not the request, is what to draw.
  'aster:toolbar:list': () => Promise<string[]>
  'aster:toolbar:pin': (id: string) => Promise<string[]>
  'aster:toolbar:unpin': (id: string) => Promise<string[]>
  'aster:toolbar:reorder': (ids: string[]) => Promise<string[]>
  'aster:settings:read': () => Promise<AppearanceSettings>
  'aster:settings:write': (patch: Partial<AppearanceSettings>) => Promise<AppearanceSettings>
  'aster:settings:language': (language: string) => Promise<string>
  // Web search: the chosen service and whether each has a key. The key itself is write-only.
  'aster:search:state': () => Promise<SearchState | null>
  'aster:search:setProvider': (provider: SearchProviderId) => Promise<SearchState | null>
  'aster:search:connect': (input: { provider: SearchProviderId; key: string }) => Promise<SearchState | null>
  'aster:search:disconnect': (provider: SearchProviderId) => Promise<SearchState | null>
  'aster:firstrun:done': () => Promise<boolean>
  // Batch two: the agent and app channels. Only the ones whose return shape is written down somewhere real -
  // `aster:agent:prompt` and `aster:update:check` are deliberately absent: their returns are not pinned down
  // yet (prompt has no declared type on either side, update:check returns a union I have not read to the end),
  // and a contract entry that guesses is the failure this file exists to stop.
  'aster:agent:presence': () => Promise<PresenceSnapshot>
  'aster:agent:runTabs': () => Promise<RunTabsOffer | null>
  'aster:agent:closeRunTabs': (replyId: string) => Promise<{ closed: number; restorable: Array<{ url: string; title: string }> }>
  'aster:agent:keepRunTabs': (replyId: string) => Promise<boolean>
  'aster:agent:state': () => Promise<AgentState>
  /** Look again for CLI engines now, discarding the cached answer; resolves with the new state. */
  'aster:agent:refreshEngines': () => Promise<AgentState | null>
  'aster:agent:stop': () => Promise<StopReport | null>
  'aster:agent:stopSubagent': (input: { callId: string; index: number }) => Promise<boolean>
  'aster:agent:switchEngine': (input: { engineId: string; model: string; effort?: string | null }) => Promise<AgentState>
  'aster:agent:sendNow': (id: string) => Promise<AgentState>
  'aster:agent:queueRemove': (id: string) => Promise<AgentState>
  'aster:agent:retry': () => Promise<AgentState>
  'aster:agent:chats': () => Promise<ChatSummary[]>
  'aster:agent:chatNew': () => Promise<AgentState>
  'aster:agent:chatOpen': (id: string) => Promise<AgentState>
  'aster:agent:chatRename': (id: string, name: string) => Promise<AgentState>
  'aster:agent:chatDelete': (id: string) => Promise<AgentState>
  'aster:agent:chatBranch': (messageId: string, chatId?: string) => Promise<AgentState>
  // Composer attachments live on disk under `<userData>/draft-media/<chatId>/`; the draft keeps the path.
  'aster:draft:put': (input: { chatId: string; id: string; mediaType: string; data: string }) => Promise<string>
  'aster:draft:read': (chatId: string, path: string) => Promise<{ mediaType: string; data: string } | null>
  'aster:draft:clear': (chatId: string) => Promise<boolean>
  'aster:mcp:states': () => Promise<McpState>
  'aster:mcp:reload': () => Promise<McpState>
  'aster:app:version': () => Promise<string>
  'aster:app:quit': () => Promise<void>
  // Batch three: the tab channels, all eighteen. Two are worth reading twice. `activate` answers with the tab it
  // switched to (`TabInfo | null`), not with `void`, so a caller can repaint from the answer instead of guessing.
  // And `closeOthers` reports what it closed *and what could be reopened* - the pinned tabs it deliberately keeps
  // are the reason a bare count would be a lie.
  'aster:tabs:list': () => Promise<TabInfo[]>
  'aster:tabs:create': (options: CreateTabOptions) => Promise<Maybe<TabInfo>>
  'aster:tabs:activate': (id: number) => Promise<Maybe<TabInfo>>
  'aster:tabs:close': (id: number) => Promise<void>
  // Replaces the window's user tabs with these urls in the profile now on screen. A space switch and a
  // profile move both use it, so the moment between closing the last tab and opening the first does not
  // create a New Tab nobody asked for. It reports that it ran; there is no tab list to read back.
  'aster:tabs:replay': (urls: string[], activeIndex: number) => Promise<boolean>
  'aster:tabs:closeOthers': () => Promise<CloseOthersReport>
  'aster:tabs:navigate': (id: number | undefined, input: string) => Promise<Maybe<TabInfo>>
  'aster:tabs:back': (id?: number) => Promise<void>
  'aster:tabs:forward': (id?: number) => Promise<void>
  'aster:tabs:reload': (id?: number) => Promise<void>
  'aster:tabs:stop': (id?: number) => Promise<void>
  'aster:tabs:newPrivate': () => Promise<Maybe<TabInfo>>
  'aster:tabs:setMuted': (id: number, muted: boolean) => Promise<TabInfo | null>
  'aster:tabs:peek': (id: number) => Promise<TabPeek | null>
  'aster:tabs:setSplit': (id: number | null) => Promise<number | null>
  'aster:tabs:splitId': () => Promise<number | null>
  'aster:tabs:takeOver': (id: number) => Promise<TabInfo | null>
  'aster:tabs:handBack': (id: number) => Promise<TabInfo | null>
  // Ordering and pinning are one gesture on screen and one decision here. The target is the pure model's
  // input, not a pair of booleans: "move to index 2 and out of a group" has to be applied atomically, or a
  // failed second call leaves a tab in a group the user already left.
  'aster:tabs:move': (id: number, target: DropTarget) => Promise<boolean>
  'aster:tabs:setPinned': (id: number, pinned: boolean) => Promise<Maybe<TabInfo>>
  // The groups themselves. Read as one list because a tab's `groupId` is only meaningful against it,
  // and written per field because rename, colour and collapse are three separate user intents.
  'aster:groups:list': () => Promise<TabGroupInfo[]>
  'aster:groups:create': (name: string, color: string) => Promise<TabGroupInfo | null>
  'aster:groups:setName': (id: string, name: string) => Promise<TabGroupInfo[]>
  'aster:groups:setColor': (id: string, color: string) => Promise<TabGroupInfo[]>
  'aster:groups:setCollapsed': (id: string, collapsed: boolean) => Promise<TabGroupInfo[]>
  'aster:groups:remove': (id: string) => Promise<TabGroupInfo[]>
  'aster:tabs:debugTakeOver': (id: number) => Promise<TabInfo | null>
  // Batch four: layout. Both handlers delegate to void methods, so there is nothing to read back - and that is
  // worth writing down, because "returns nothing" and "returns undefined because the manager is missing" look the
  // same to a caller who only awaits. `Promise<void>` says the answer carries no information, which is true.
  'aster:layout:setContentBounds': (bounds: Rect) => Promise<void>
  'aster:layout:setPageHidden': (hidden: boolean) => Promise<void>
  // Window identity and creation. `kind` is what the renderer reads once to hide the agent surface in a
  // private window; it is answered from the sender's window, never from the payload.
  'aster:window:new': () => Promise<boolean>
  'aster:window:kind': () => Promise<WindowKind>
  'aster:little:moveToAster': () => Promise<boolean>
  // Bookmarks and downloads. Both are lists owned by main and rendered as `aster://` pages, so the
  // only channels the chrome needs are read/add/remove plus a way to open the page itself. `query`
  // is separate from `list` because an empty search and an empty list are different answers.
  'aster:bookmarks:list': () => Promise<BookmarkEntry[]>
  'aster:bookmarks:query': (text: string) => Promise<BookmarkEntry[]>
  'aster:bookmarks:add': (url: string, title: string) => Promise<BookmarkEntry | null>
  'aster:bookmarks:restore': (bookmark: BookmarkEntry, index: number) => Promise<BookmarkEntry | null>
  'aster:bookmarks:remove': (url: string) => Promise<boolean>
  'aster:bookmarks:open': () => Promise<Maybe<TabInfo>>
  'aster:downloads:list': () => Promise<DownloadRow[]>
  'aster:downloads:open': () => Promise<Maybe<TabInfo>>
  // Media found on a page. `list` omits the tab id for the active tab; a download answers with the row
  // it started or the reason it did not, because a disabled button with no explanation is a dead end.
  'aster:media:list': (tabId?: number) => Promise<MediaItem[]>
  'aster:media:download': (tabId: number, itemId: string, quality: MediaQuality) => Promise<MediaDownloadResult>
  'aster:media:tools': () => Promise<MediaToolsState>
  // Skills, the market and suggestions.
  'aster:skills:list': () => Promise<SkillListRow[]>
  'aster:skills:read': (name: string) => Promise<string>
  'aster:skills:save': (input: { name: string; content: string }) => Promise<{ name: string; file: string; updatedAt: number } | null>
  'aster:skills:delete': (name: string) => Promise<boolean>
  'aster:skills:market': () => Promise<MarketView>
  'aster:skills:marketRefresh': () => Promise<MarketView>
  'aster:skills:marketAdd': (id: string) => Promise<MarketMutation>
  'aster:skills:marketUpdate': (id: string, force: boolean) => Promise<MarketMutation>
  'aster:skills:suggestions': () => Promise<SkillSuggestionsView>
  'aster:skills:suggestionDismiss': (id: string) => Promise<SkillSuggestionsView | null>
  'aster:skills:suggestionOffered': (id: string) => Promise<SkillSuggestionsView | null>
  'aster:skills:saveFromChat': (input: { offerId?: string; chatId: string }) => Promise<AgentState | null>
  'aster:skills:answer': (input: { messageId: string; answer: string }) => Promise<AgentState | null>
  'aster:skills:edit': (input: { messageId: string; content: string }) => Promise<AgentState | null>
  'aster:skills:undo': (messageId: string) => Promise<AgentState | null>
  // The four the skills slice grew and did not write down. `record` is the menu's and the palette's one
  // toggle: it answers with the recording state after the press, so a caller can render it without a
  // second round trip. `offer` / `lessons` / `reveal` came with the one-press try and site lessons.
  'aster:skills:record': () => Promise<{ recording: boolean; steps: unknown[] }>
  'aster:skills:offer': (input: SkillOfferRequest) => Promise<SkillOfferResult>
  'aster:skills:lessons': () => Promise<SiteLessonRow[]>
  'aster:skills:reveal': () => Promise<string>
  'aster:settings:skills': () => Promise<SkillSettings>
  'aster:settings:skillsWrite': (patch: Partial<SkillSettings>) => Promise<SkillSettings>
}

export type ChannelName = keyof IpcContract

/** The arguments a channel takes, as the caller must supply them. */
export type ChannelArgs<C extends ChannelName> = Parameters<IpcContract[C]>

/** What a channel resolves to on the calling side. */
export type ChannelResult<C extends ChannelName> = Awaited<ReturnType<IpcContract[C]>>
