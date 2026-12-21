import type { EngineInfo, FallbackFrom } from './engines'
import type { ExtensionResult, ExtensionState } from './extensions'
import type { ShellPage } from './pages'
import type { SkillSuggestionsView } from './skill-suggestions'
import type { MarketView } from './skill-market'
import type { MediaToolsState } from './media'
import type { RemoteTunnel } from './remote'
import type { SignInRow } from './signins'
import type { AuthPrompt } from './auth'

import type { RunTabsOffer } from './agent-run-tabs'
import type { WebRtcPolicy } from './webrtc-policy'

export type ProviderProtocol = 'openai-chat' | 'anthropic-messages'


export interface ProviderConfig {
  baseUrl: string
  apiKey: string
  model: string
  protocol: ProviderProtocol
  /**
   * Whether the configured model accepts image input.
   *
   * Off by default: a text-only model that is sent a screenshot answers with a 400, and the user reads
   * that as the agent being broken. The setting is the one fact only the user knows - the provider's
   * `/models` answer does not carry it.
   */
  supportsImages: boolean
}

export type UiLanguage = 'system' | 'zh-CN' | 'en'

export interface Settings {
  provider: ProviderConfig
  /**
   * The UI language: the system's, or one this app speaks.
   *
   * Top level rather than under `behaviour` on purpose - it is not a rule about how tabs are tidied, it is
   * the language of every string on screen, and putting it beside those rules would suggest otherwise.
   */
  language: UiLanguage
  restoreSession: boolean
  /**
   * Whether the first run has been answered.
   *
   * `true` for anyone whose settings were written before this existed: an upgrade is not a first run, and a
   * wizard appearing over somebody's existing profile is the kind of surprise that reads as a bug.
   */
  firstRunDone: boolean
  agentTabLimit: number
  /** The five keys the settings surface owns in P0. More arrive with their own batches. */
  appearance: AppearanceSettings
  /** Rules that rewrite what the browser does, rather than how it looks. */
  behaviour: BehaviourSettings
  /** How the network is reached. Kept apart from `behaviour`: this one changes routing, not content. */
  proxy: ProxySettings
  /** Which engine/model does work that is not the visible conversation. Empty means follow it. */
  agentModels: AgentModelsSettings
  /**
   * The model each engine was last used with, by engine id.
   *
   * Only the composer's menu reads it (the "last used" tag); it is **not** how a conversation remembers
   * its runner - that is `chat.engineId + chat.model`, and mixing the two would let a menu tag
   * decide which model a reopened chat runs. A missing engine has simply never been used.
   *
   * `{}` is the one empty value: an install that never switched has never had a last-used pair, and
   * `undefined` would make "never chosen" and "chosen and cleared" look the same on disk.
   */
  engineModels: EngineModelMap
  /**
   * The engine a new conversation starts on.
   *
   * `''` means nobody has chosen one: new chats keep inheriting the open conversation's asked-for
   * pair, which is what they did before this existed. A settings file written before this field
   * reads back as `''` for the same reason `engineModels` reads back as `{}` - an upgrade must not
   * move everybody onto an engine they did not pick.
   */
  defaultEngine: string
  /** Whether a run teaches the notes a site's skill carries. On unless Settings turns it off. */
  siteLearning: boolean
  /**
   * Where the skills market index is fetched from. Empty is the default and means no market: Aster
   * does not ship somebody else's catalogue, and an install that never sets this never reaches out.
   */
  skillsMarketUrl: string
  /** Sites where the person turned the selection bar off with its eye button. Lower-case hosts. */
  hiddenSelectionSites: string[]
  /** Sites whose pages are translated automatically (a manual translation adds one). Lower-case hosts. */
  translateAutoSites: string[]
  /** Sites never translated automatically. Lower-case hosts, subdomains included. */
  translateNeverSites: string[]
  /** Sites the activity recorder never touches. Lower-case hosts, subdomains included. */
  activityExcludedSites: string[]
  /** Remote access (shared/remote.ts) is on. Off until Settings turns it on. */
  remoteAccess: boolean
  /** The Profile remote agents may drive; '' until one is chosen. */
  remoteProfileId: string
  /** The Profile this app made for remote use, if it made one: choosing it needs no warning. */
  remoteOwnProfileId: string
  /** How the link reaches this computer. */
  remoteTunnel: RemoteTunnel
  /** Your own tunnel's public hostname (named tunnel only). */
  remoteHostname: string
  /** Turn remote access off after this many hours unused; 0 means never. */
  remoteAutoOffHours: number
  /** In-page translation: how a translation is drawn and which sites it applies to by itself. */
  translate: TranslateSettings
}

/** The page translation preferences. Site entries are registrable domains, lower-case. */
export interface TranslateSettings {
  /** Sites translated as soon as a page loads. */
  always: string[]
  /** Sites never translated automatically. A manual request still works. */
  never: string[]
}

/**
 * A non-conversation job's model. Empty strings mean "follow the conversation", which is also the
 * default: an install that never opens this section keeps the single-model behaviour it had.
 */
export interface AgentModelChoice {
  engineId: string
  model: string
}

/** Engine id to the model id last used on it. Both sides are non-empty, trimmed ids. */
export type EngineModelMap = Record<string, string>

export interface AgentModelsSettings {
  /** Work an agent delegates to a sub-agent. */
  subagent: AgentModelChoice
  /** Background jobs: activity notes, saving a skill, site learning. */
  background: AgentModelChoice
  /** The translation page and the selection translator. */
  translate: AgentModelChoice
}

export interface ProxySettings {
  mode: 'system' | 'direct' | 'fixed' | 'pac'
  /** For fixed: the protocol Electron should speak to the proxy. */
  protocol: 'http' | 'https' | 'socks4' | 'socks5'
  host: string
  port: number
  pacUrl: string
  bypass: string
  webRtcPolicy: WebRtcPolicy
}

export interface BehaviourSettings {
  /**
   * Where page content lives. `shared` is the default session (today's behaviour); `split` puts pages in
   * their own persisted partition so a page cannot reach the shell's session.
   *
   * A choice rather than a default: switching to `split` copies cookies forward but not localStorage or
   * IndexedDB, so some sites come back logged out. That is a trade, not a bug, and it is why the safe value
   * is the one that changes nothing.
   */
  sessionLayout: 'shared' | 'split'
  /**
   * Plain links open in a Quick Look card instead of navigating.
   *
   * Off by default: a browser that changes where a click takes you without being asked has broken the
   * one gesture everybody already knows. The link menu's "open in quick look" row works either way.
   */
  openLinksInQuickLook: boolean
  /** Shorten tab titles that carry a site name and a notification count. */
  tidyTabTitles: boolean
  /** Clean up the filename a server proposes for a download. */
  tidyDownloadNames: boolean
  /**
   * Quitting from the keyboard warns first: Ctrl+Q must be held for about a second, and letting go
   * cancels. On by default, as Chrome does; a quit from the menu quits at once.
   */
  warnBeforeQuit: boolean
  /** Minutes of inactivity after which a tab may be discarded. 0 disables it. */
  cleanAfterMinutes: number
  /** `external` hands the url to the system browser; `rewrite` loads the replacement instead. */
  routes: Array<{ pattern: string; kind: 'external' | 'rewrite'; target?: string }>
  /**
   * Where a regular window's `window.open` / `target=_blank` link lands: a Little Window over the work
   * in progress (the default) or a foreground tab in the same window. Private windows ignore it, because
   * their popup must stay in the private session.
   */
  newWindowTarget: 'little' | 'tab'
}

/**
 * The accent family a theme paints, independent of light or dark.
 *
 * `sky` is the palette `:root` already carried before this choice existed, so it is also the value an
 * install that never opens Appearance keeps. The other two shift the accent hue and the backboard that
 * surrounds it, and leave every ink and surface role alone - a second copy of the whole palette would
 * be three palettes to keep in contrast, not one.
 */
export type ThemeColor = 'sky' | 'lavender' | 'mint'

export const THEME_COLORS: readonly ThemeColor[] = ['sky', 'lavender', 'mint']

export interface AppearanceSettings {
  theme: 'light' | 'dark' | 'system'
  /** The accent family; defaults to the stylesheet's own (`sky`). */
  themeColor: ThemeColor
  /** Multiplier on the base font size, 0.8 - 1.4. */
  fontScale: number
  newTabUrl: string
  homepageUrl: string
  /** Whether the agent panel starts open. */
  agentPanelOpen: boolean
}

export interface TabInfo {
  id: number
  title: string
  url: string
  displayUrl: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  agent: boolean
  /**
   * 这页当初是不是 Agent 开的。
   *
   * 与 `agent` 不同：`agent` 是**当前归谁**，用户接管后翻成 false；`agentOwned` 记的是**来路**，
   * 接管后仍是 true。UI 靠它决定重启后还显不显示「交还」。可选：拿不到时按 `agent` 兑底。
   */
  agentOwned?: boolean
  group: string
  /**
   * 是否固定在侧栏顶部。固定的标签仍是活标签，只是换了一种画法。
   *
   * 可选是为了兼容旧的 TabInfo 字面量（测试里的调试行）；主进程总会写这个字段。
   */
  pinned?: boolean
  /**
   * 用户分组 id，空串表示未分组。
   *
   * 与 `group` 分开：`group` 是 agent 自己的分组标签，用户分组有自己的名字、颜色和折叠状态，
   * 两者不能合并——agent 分组的行为在接管/交还里已经被测试钉住了。
   */
  groupId?: string
  color: string
  crashed: boolean
  /**
   * 隐私标签页：用的是内存会话，不写历史、不写活动记录、不进会话恢复。
   *
   * 它不是私密窗口。写清楚是因为「私密窗口」和「隐私标签页」在收尾上差得很远：前者要另一套窗口层，
   * 后者是同一层窗口里的一页；把后者说成前者，是对用户撒谎。
   */
  private?: boolean
  /**
   * 这一页是不是被用户静音了。
   *
   * 网页自己出声时没有别的办法停下来，所以这个状态要能被看见：只做菜单项而不显示状态，等于
   * 用户点了之后不知道成功了没有。
   */
  muted?: boolean
  /**
   * 这一页的站点图标，指向本机缓存（`aster-favicon://`）。
   *
   * 省略表示本站还没有图标：侧栏此时用色点（标签行）或首字母（固定瓦片）占位。
   * 只存本地地址，不存外链——否则侧栏每次重绘都会向站点发一次请求。
   */
  favicon?: string
  /**
   * 这一页浏览在哪个配置文件里；隐私标签页没有配置文件，省略。
   *
   * 侧栏不需要它来决定画法，但扩展的标签列表需要它把别的配置文件的页面挡在外面。
   */
  profileId?: string
  /**
   * 这一页由外壳自己画（见 `shared/pages.ts`），不是一个文档。
   *
   * 可选：普通网页标签没有这个字段。主进程在这种标签上不挂视图，renderer 用页面区自己画；
   * 地址栏和会话恢复仍按 `url` 走，所以对一个用户来说它还是一个普通标签。
   */
  shellPage?: ShellPage
}

export interface TabGroupInfo {
  /** Stable id referenced by `TabInfo.groupId`; never shown to the user. */
  id: string
  name: string
  /** A palette id (`blue`, `rose`, ...), not a hex value: the stylesheet owns the actual colour. */
  color: string
  collapsed: boolean
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface CreateTabOptions {
  url?: string
  active?: boolean
  agent?: boolean
  group?: string
  /** Open pinned, or restore one that was pinned. Pinned tabs are never in a user group. */
  pinned?: boolean
  /** The user group to join, when restoring a saved tab. */
  groupId?: string
  /** Opens in the in-memory session and is left out of history, activity, downloads and restore. */
  private?: boolean
  /** The caller that created the tab. User-created and legacy tabs default to 'user'. */
  owner?: string
  /** Who opened the tab; survives a user take-over. */
  openedBy?: string
}

export interface AgentToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export type AgentMessageStatus = 'running' | 'done' | 'error' | 'stopped'

export interface AgentImage {
  mediaType: string
  /** Base64, without the `data:` prefix. */
  data: string
}

export interface AgentReference {
  /** The tab that was referenced, when it still exists. */
  tabId?: number
  title: string
  url: string
}

/**
 * Why a run ended early.
 *
 * One name for the unions below, because the agent publishes it, the transcript stores it and the run card
 * words it: three copies of the same literal set drift apart silently the day a fourth reason appears.
 *
 * `user` is the ordinary case - somebody pressed Stop - and it is a value rather than an absent field so the
 * card's sentence is chosen from the same place as the two removal cases. The panel used to carry the stop in
 * `error`, which is how a run the person asked to end was reported as something needing attention.
 * `skill-removed-inconsistent` words the same as `skill-removed`: the record and the run's status disagreed,
 * the skill is gone and nothing is running, so the removal sentence is still the true one.
 */
export type SkillStopReason =
  | 'user'
  | 'skill-removed'
  | 'skill-removed-requested'
  | 'skill-removed-inconsistent'

export interface AgentMessage {
  id: string
  role: 'user' | 'assistant' | 'tool'
  text: string
  /** Present for tool messages. */
  toolName?: string
  args?: unknown
  result?: unknown
  /** Progress that belongs to the call rather than to its answer (a delegate's helpers). */
  details?: unknown
  status?: AgentMessageStatus
  startedAt: number
  endedAt?: number
  /**
   * A divider or a card rather than a turn. The engine switch is stored in the one transcript so the
   * history has one copy, while the renderer localizes the sentence. The skill kinds carry the result
   * the save/ask tools produced, so the card can offer Edit, answer and Undo without a second store.
   */
  kind?: 'engine-switch' | 'skill-question' | 'skill-saved' | 'browser-note'
  /** The runner a switch moved to, and the model it will use. */
  engineId?: string
  engineName?: string
  model?: string
  /** For a switch divider: how many earlier wire messages the new runner was not given. */
  omitted?: number
  /** Images and page references attached to a user turn. Stored without image bytes on disk. */
  images?: AgentImage[]
  references?: AgentReference[]
  /** The skill selected for this turn, by name. */
  skill?: string
  /**
   * Why a stopped turn stopped, when the reason matters to the person reading it. `skill-removed` is the
   * one case where the run was stopped by something other than Stop: the skill it was using was deleted,
   * so "it failed" would be the wrong sentence for it.
   */
  stopReason?: SkillStopReason
  /** The host the person had open when they asked. The suggestion ledger counts a request per site. */
  site?: string
}

/**
 * One streaming message, carried by an incremental event instead of a full `AgentState` snapshot.
 * `revision` shares the snapshot counter, so a late delta is dropped by the same guard as a late state.
 */
export interface AgentMessageDelta {
  chatId: string
  message: AgentMessage
  revision: number
}

export interface ChatSummary {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  messageCount: number
  preview?: string
  /** A legacy chat that could not be migrated is visible but cannot be continued or changed. */
  readOnly?: boolean
}

export type AgentRunStatus = 'idle' | 'starting' | 'running' | 'error'

/** How a message sent during a run reaches the agent. */
export type DeliveryMode = 'steer' | 'followUp'

/** The automatic retry currently waiting in the model call. */
export interface AgentRetryState {
  attempt: number
  maxAttempts: number
  delayMs: number
  error: string
}

/** A message the user sent while a reply was still running. */
export interface QueuedPrompt {
  id: string
  text: string
  createdAt: number
  images: number
  references: number
  skill?: string
  mode: DeliveryMode
}

import type { EngineFailure } from './engine-failure'

export interface AgentState {
  status: AgentRunStatus
  /** The open chat is a read-only legacy record; the input is disabled and a notice is shown. */
  chatReadOnly?: boolean
  /** The skill the running turn is using, when there is one; the page names it when asking to delete. */
  runningSkill?: string
  /**
   * Why the current or just-finished run was stopped. The run card words this, and the error text keeps its
   * mouth shut while it is set: "you asked it to stop and it is finishing up" is not a failure.
   */
  runStopReason?: SkillStopReason
  /**
   * Monotonic per agent process. An RPC answer and a pushed event can describe two moments; the
   * renderer keeps the newer one instead of letting whichever arrived last overwrite it.
   */
  revision?: number
  configured: boolean
  providerLabel: string
  model: string
  /**
   * The last failure, as data: which cause, which model, which endpoint, and the engine's own words.
   * The panel renders a sentence from it; `error` keeps the plain string for everything that needs one.
   */
  failure?: EngineFailure
  /** The runner this conversation is on, and the one the next message will use. */
  engineId?: string
  engineName?: string
  /**
   * The conversation's stored runner is not the one that can run yet, so this reply runs on a
   * fallback. The header names the fallback; the composer says why, in one line, instead of letting
   * the person believe the stored choice is what ran.
   */
  selectionProvisional?: boolean
  /**
   * The pair that could not run, as data: which runner, its name, which model, and which of the three
   * ways it was unavailable. Present exactly when `selectionProvisional` is - the boolean says that
   * something fell back, this says what.
   */
  fallbackFrom?: FallbackFrom
  /** The stored effort preference (not the negotiated level). */
  effort?: string
  /** The last send was run at a level other than the stored one. */
  effortAdjusted?: boolean
  /** Every runner, with its models and readiness, for the composer's menu. */
  engines?: EngineInfo[]
  /**
   * CLIs that exist but cannot be used, with the reason verbatim.
   *
   * The catalog keeps them out of the menu - a row that fails on its first message is worse than no
   * row - but the composer must be able to say "found it, could not run it" instead of "install a
   * CLI", which is a different sentence and the wrong advice.
   */
  unavailableEngines?: Array<{ id: string; name: string; reason: string; failure?: 'timeout' | 'exit' | 'no-version' }>
  /** Messages waiting behind the running reply, oldest first. */
  queue?: QueuedPrompt[]
  /** Present while the model call is waiting to try again. */
  retry?: AgentRetryState
  chatId?: string
  chatName?: string
  error?: string
  messages: AgentMessage[]
}

export interface PromptRequest {
  text: string
  activeTabId?: number
  /** Images to attach to this turn. */
  images?: AgentImage[]
  /** Pages quoted by the user; the model gets their titles and URLs, not their contents. */
  references?: AgentReference[]
  /** A locally saved skill to apply to this turn. */
  skill?: string
  /** Filled by main from the active tab, so the suggestion ledger can count per site. */
  site?: string
  /** While a run is active: steer injects before the next model call, followUp waits for the run. */
  mode?: DeliveryMode
}

/** Events main relays to the shell. */
/**
 * Something the shell should tell the user about, sent from main because the page that did it is a
 * generated document with no bridge of its own. The renderer turns the kind into words; main only
 * says what happened, so the notice follows the interface language rather than the page's.
 */
export type UxNotice =
  | { readonly kind: 'bookmark-added'; readonly url: string; readonly title: string; readonly addedAt: number }
  | { readonly kind: 'bookmark-removed'; readonly url: string; readonly title: string; readonly addedAt: number; readonly index: number }
  | { readonly kind: 'downloads-cleared'; readonly count: number }
  | { readonly kind: 'download-done'; readonly name: string }
  | { readonly kind: 'activity-cleared'; readonly count: number }

export type AsterEvent =
  | { type: 'tabs'; tabs: TabInfo[]; activeId: number | null; groups?: TabGroupInfo[] }
  | { type: 'agent'; state: AgentState }
  | ({ type: 'agentMessage' } & AgentMessageDelta)
  | { type: 'agentShow' }
  | { type: 'runTabs'; offer: RunTabsOffer | null }
  | { type: 'permission'; card: PermissionCard | null }
  | { type: 'authPrompt'; prompt: AuthPrompt | null }
  | { type: 'window'; maximized: boolean }
  | { type: 'quit'; warning: boolean }
  | {
      type: 'presence'
      seq: number
      tabs: Record<number, { state: string; holder: string; canStartRound: boolean; label: string }>
    }
  | { type: 'ux'; notice: UxNotice }
  | { type: 'extensions'; state: ExtensionState }
  | { type: 'extensionResult'; result: ExtensionResult }
  | {
      type: 'profiles'
      profiles: Array<{ id: string; name: string; createdAt: number; spaceCount: number }>
    }
  | { type: 'settings'; settings: Omit<Settings, 'provider'> & { provider: Omit<ProviderConfig, 'apiKey'> & { hasKey: boolean } } }
  | { type: 'suggestions'; state: SkillSuggestionsView }
  | { type: 'market'; view: MarketView }
  | { type: 'media'; tabId: number; count: number }
  | { type: 'media-tools'; state: MediaToolsState }
  | { type: 'signins'; rows: SignInRow[] }

export type BrowserApiMethodName =
  | 'list_tabs'
  | 'read_tab'
  | 'screenshot_tab'
  | 'open_tab'
  | 'navigate_tab'
  | 'close_tab'
  | 'confirm_action'
  | 'list_media'
  | 'download_video'
  | 'media'

export type ConfirmAction = 'send' | 'post' | 'submit' | 'pay' | 'delete' | 'upload' | 'run'

/** Actions for which a per-origin yes is safe to offer. High-risk actions always ask. */
export const REMEMBERABLE_ACTIONS: readonly ConfirmAction[] = ['send', 'post', 'submit']

/**
 * The actions that always ask, and say so. Paying, deleting and uploading leave the page's own state
 * behind: a remembered yes there would let a later page repeat the act without anyone watching.
 */
export const HIGH_RISK_ACTIONS: readonly ConfirmAction[] = ['pay', 'delete', 'upload']

/**
 * An external media command, as the card must describe it.
 *
 * Kept with the request rather than in the card's generic fields: the command is one string that must be
 * shown verbatim, and the risks are why the card exists. `rememberable` is decided by the owner of the
 * grants (a folder too wide to allow, or an option that runs another program, makes it false).
 */
export interface MediaRunRequest {
  program: string
  command: string
  risks: Array<{ kind: 'unsandboxed' | 'outside'; detail: string; folder?: string }>
  rememberable: boolean
}

export interface ConfirmActionRequest {
  action: ConfirmAction
  /** One sentence saying exactly what will happen. */
  summary: string
  detail?: string
  tabId?: number
  url?: string
  recipient?: string
  /** The message/post/comment exactly as it will go. */
  message?: string
  amount?: string
  merchant?: string
  item?: string
  details?: string[]
  /** Present for `action: 'run'`: the command and the reasons it needs a yes. */
  media?: MediaRunRequest
}

export interface PermissionCard {
  id: string
  action: ConfirmAction
  summary: string
  site?: string
  tabId?: number
  tabTitle?: string
  url?: string
  detail?: string
  recipient?: string
  message?: string
  amount?: string
  merchant?: string
  item?: string
  details?: string[]
  /** A command shown verbatim (the media tool's card). */
  command?: string
  rememberable: boolean
  destructive: boolean
  createdAt: number
}

export interface ConfirmActionResult {
  allowed: boolean
  remembered?: boolean
  /** True when the page navigated while the card waited; the old grant was withdrawn. */
  changed?: boolean
  /**
   * The single-use write token, present only when the answer was `allowed` and the card named a tab.
   *
   * It travels to the model and comes back with the write, which is what makes "approved for this tab,
   * this action, this summary" checkable at the moment of the write instead of only at the card.
   * Deliberately optional: the remembered path and a url-only card have nothing to bind a token to.
   */
  approval?: {
    readonly token: string
    readonly tabId: number
    readonly kinds: readonly string[]
    readonly summaryHash: string
    readonly expiresAt: number
  }
}

/** What the external MCP servers reported, for the settings page. */
export type McpServerStatus = 'starting' | 'ready' | 'failed' | 'stopped'

export interface McpServerReport {
  readonly name: string
  readonly status: McpServerStatus
  readonly tools: ReadonlyArray<{ readonly name: string; readonly description: string }>
  readonly reason?: string
}

export interface McpState {
  readonly states: readonly McpServerReport[]
  /** Why part of `mcp.json` was refused, when it was. */
  readonly problem: string | null
}

/** Ad blocking: what the store holds, and what the settings page reads. */
export interface AdblockState {
  enabled: boolean
  /** The user's own rules, in the order they wrote them. */
  rules: string[]
  /** Hosts the blocker never touches, lowercased. */
  allowlist: string[]
}

export interface AdblockListStatus {
  id: string
  name: string
  url: string
  enabled: boolean
  /** Compiled rules in the cached copy, and how many lines the matcher had to refuse. */
  rules: number
  invalid: number
  /** When the cached copy was fetched, or null when it never was. */
  updated: number | null
}

export interface AdblockSubscriptions {
  lists: AdblockListStatus[]
  /** The oldest fetch among the enabled lists, or null when none has been fetched. */
  updated: number | null
  /** List ids whose last refresh failed; their previous copy is still in use. */
  failures: string[]
}

export interface AdblockReport extends AdblockState {
  /** Requests cancelled in this run. Zero on a fresh start is expected, not a failure. */
  blocked: number
  subscriptions: AdblockSubscriptions
}
