import { BrowserWindow, Menu, Notification, app, dialog, ipcMain, nativeTheme, net, powerMonitor, protocol, safeStorage, screen, session as electronSession, shell, type DownloadItem } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, resolve, sep } from 'node:path'

import { placeSelectionBar, selectionBarSize } from '../shared/selection-bar-model'
import { fill, pageCopy, resolvePageLanguage, type PageLanguage } from '../shared/page-copy'
import { historySummary } from './history-summary'
import { applyFontScale, assertFontScaleAnchor } from './page-tokens'
import { UndoSnapshot } from './undo-snapshot'
import { SELECTION_EVENT_CHANNEL, SELECTION_PLACE_CHANNEL, selectionEventOf } from '../shared/selection-protocol'
import { selectionCopy } from '../shared/selection-copy'
import { writeRefusal } from '../shared/selection-write'
import { SelectionCards } from './selection-cards'
import { BrowserManager, inMemorySessionFor, privateSessionFor, setExtensionTabs, type ActivityTraceEvent } from './browser-manager'
import { BrowserRouter } from './browser-router'
import { siteOfTab, withoutPrivateReferences } from './prompt-site'
import { AgentRunTracker } from './agent-run'
import { AgentNotifications } from './agent-notifications'
import { attentionCopy } from './agent-notification-copy'
import { firstSentence } from '../shared/agent-attention'
import { offerTabIds, type RunTabsOffer } from '../shared/agent-run-tabs'
import { WindowRegistry } from './window-registry'
import { appArguments, classifyPath, launchTargets } from './launch-targets'
import { ExtensionManager, MissingFilesError } from './extensions/manager'
import { ExtensionShims } from './extensions/shims'
import { DnrManager } from './extensions/dnr/manager'
import { protectedFromExtensions } from './extensions/protected-pages'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { removeStorePackage, setupExtensionSupport } from './extensions/host'
import {
  installPackageFile,
  loadUnpackedFolder,
  pickFolder,
  pickPackage,
  reloadUnpacked,
  type InstallTarget
} from './extensions/install'
import type { ExtensionPrompt, ExtensionResult, ExtensionState } from '../shared/extensions'
import { parseSessionWindows, serializeSessionWindows, type SessionSnapshot, type SessionWindows } from '../shared/tab-session'
import type { DropTarget } from '../shared/tab-drag'
import { userDataDecision, defaultProfilePath } from './user-data-override'
import { DEFAULT_WINDOW_STATE, parseWindowStates, serializeWindowStates, type WindowState } from './window-state'
import { registerShortcuts, ACTION_EVENT, type ShortcutBinding } from './shortcuts'
import { QuitHold } from './quit-hold'
import { buildAppMenuTemplate } from './app-menu'
import { collisions, overrideProblem, sanitizeOverrides, type KeyOverrides } from './keybindings'
import { describeVerdict, verdictFor } from './update'
import {
  decisionFor,
  mapPermission,
  originOf,
  requestText,
  sanitizeDecisions,
  withDecision,
  type SitePermission,
  type SitePermissionDecision
} from '../shared/site-permissions'
import { littleWindowBounds, parseNewWindowTarget, privatePartitionFor, routeWindowOpen, type NewWindowTarget, type WindowKind, type WindowOpenTarget } from '../shared/window-model'
import { ACTIONS } from '../shared/actions'
import { AgentHost } from './agent-host'
import { OrganizeSessions, type OrganizePort } from './tab-organizer'
import { DRAFT_MEDIA_ROOT, clearDraftMedia, readDraftMedia, saveDraftMedia } from './draft-media'
import { SettingsStore } from './settings-store'
import { rememberEngineSwitch } from './engine-models'
import { SearchStore } from './search-store'
import { isSearchProvider, type SearchProviderId } from '../shared/search'
import { BEHAVIOUR_DEFAULTS } from './settings-rules'
import { renderQuickLookControls } from './quick-look-controls'
import { LINK_CLICK_CHANNEL, linkClickReportOf } from '../shared/quick-look'
import { AuditLog, AUDIT_LOG_FILE } from './audit-log'
import { RemoteAccess } from './remote-access'
import { RemoteSecretStore } from './remote-secrets'
import type { RemoteState } from '../shared/remote'
import { HistoryStore } from './history-store'
import type { RankedVisit } from './history-rank'
import { mergeHistoryRows, type HistoryListRow } from './history-import'
import { loadImportedHistory } from './imported-history-store'
import { FaviconStore, ICON_SCHEME } from './favicon-store'
import { siteTrust, type CertificateFacts } from './site-trust'
import { SUGGESTION_TIMEOUT_MS, fetchSuggestions } from './search-suggestions'
import { worthSuggesting } from '../shared/search-suggest'
import { DEFAULT_SLEEP_POLICY, planSleep, stillSleepable, type SleepPolicy } from './tab-sleep'
import {
  PREVIEW_WIDTH,
  canPreview,
  previewFor,
  toPreviewEntry,
  upsertPreview,
  type PreviewEntry
} from './page-previews'
import {
  DEFAULT_CPU_THRESHOLDS,
  emptyCpuState,
  evaluateCpu,
  type CpuSample,
  type CpuState,
  type CpuThresholds
} from './cpu-monitor'
import { MAX_ENTRIES as MAX_ACTIVITY_ENTRIES, type ActivityEntry } from './activity-log'
import { megabytes, sanitizeSelection } from '../shared/clear-data'
import { SkillsStore } from './skills-store'
import { SkillMarket } from './skill-market'
import { SkillSuggestions } from './skill-suggestions'
import type { MarketView } from '../shared/skill-market'
import { parseSkillFile } from '../shared/skill-file'
import { PermissionStore } from './permission-store'
import { ToolbarStore } from './toolbar-store'
import { ZoomStore } from './zoom-store'
import { BookmarkStore } from './bookmark-store'
import { BOOKMARKS_CSS, renderBookmarksPage } from './bookmarks-page'
import { ActivityStore } from './activity-store'
import { inferLoginState, redactCookies } from './login-state'
import {
  ImportCoordinator,
  type ImportHost,
  type ImportProfileTarget,
  type PreparedProfile
} from './import/coordinator'
import { browserCatalogue } from './import/sources'
import {
  acquireImport,
  importRequestOf,
  isImportSourceId,
  planTargetProfiles
} from './import/run'
import type { ArcSidebar } from './import/arc-sidebar'
import type { SessionWindow } from './import/snss'
import { runImportTask, stopImportWorker } from './import/worker-client'
import { UNNAMED_GROUP, type GroupColorId } from '../shared/user-groups'
import type { ImportRequest, ImportSourceId } from '../shared/import'
import { DownloadStore, safeDownloadName, safeSavePath, type DownloadRecord, stateFor } from './download-store'
import { MediaGrantStore } from './media-grants'
import { MediaManager } from './media-manager'
import { NetworkLog } from './network-log'
import { MediaTools } from './media-tools'
import type { MediaQuality } from '../shared/media'
import { SpacesStore } from './spaces-store'
import { ProfileStore } from './profile-store'
import {
  DEFAULT_PROFILE_ID,
  partitionDir,
  partitionOf,
  profileDataPath
} from '../shared/profiles'
import { ScheduledStore } from './scheduled-store'
import { SkillScheduleRunner } from './skill-schedule-runner'
import { siteLessons } from './site-lessons'
import { readJsonFile } from './store-file'
import { SCHEDULE_TICK_MS, sanitizeSkillSchedule } from '../shared/skill-schedule'
import type { SkillOfferRequest } from '../shared/skill-offer'
import { SignIns } from './sign-ins'
import { SignInsStore } from './signins-store'
import { blankSession, readPageIdentity } from './signin-probe'
import { RECORD_STEP_CHANNEL } from '../shared/record-protocol'
import { SkillRecorderSession } from './skill-record-session'
import { recordedStepCount } from './skill-recorder'

/**
 * The regular windows a recording can capture pages in.
 *
 * Page capture is per window - the manager holds the `webContents` and knows which tabs are private - but the
 * recording is one session for the app, so start and stop walk this list. Private and Little windows are never
 * in it: a skill written from a private visit would carry that page into the skills folder.
 */
const recordingWindows = new Set<BrowserManager>()
import {
  alreadyInTarget,
  selectionProblem,
  translateBody,
  translateEndpoint,
  translateIntoFor,
  translationModels,
  translateResult,
  type TranslateInto
} from './translate'
import { providerConfigured, providerTransportReady } from '../shared/provider-readiness'
import { pageTranslatePrompt, parseBatchAnswer, siteMatches, siteOfUrl } from './page-translate-model'
import type { PageTranslateHost } from './browser-manager'
import { TRANSLATE_CSS, renderTranslatePage } from './translate-page'
import { RECALL_CSS, renderRecallPage } from './recall-page'
import { RECALL_TIMEOUT_MS, recallBody, recallTerms } from './history-recall'
import { READER_CSS, renderReaderNotice, renderReaderPage } from './reader'
import { ACTIVITY_CSS, renderActivityPage, type ActivityView } from './activity-page'
import { readSiteJobs } from './site-jobs'
import { ACTIVITY_WINDOW, filterActivity, normalizeSiteInput } from './activity-filter'
import { ActivityRuntime } from './activity-runtime'
import { ACTIVITY_WORLD } from './activity-recorder'
import { DOWNLOADS_CSS, renderDownloadsPage } from './downloads-page'
import { ERROR_CSS, renderErrorPage } from './error-page'
import { createPageCommandListener } from './page-commands-ipc'
import type { AdblockReport, AgentModelsSettings, AgentState, AppearanceSettings, BehaviourSettings, CreateTabOptions, PermissionCard, PromptRequest, ProviderConfig, ProxySettings, ConfirmAction } from '../shared/types'
import { toElectronProxy } from './proxy'
import { AdblockStore } from './adblock-store'
import { AdblockSubscriptions } from './adblock-subscriptions'
import { compileRules, indexRules, shouldBlockIndexed, type RuleIndex } from './adblock'
import { allowlisted, hostOf, judgeable, sameSite, toEngineType } from './adblock-net'
import {
  acceptLanguages,
  chromeUserAgent,
  clientHintHeaders,
  describeIdentity,
  languageTags,
  presentsAsChrome,
  setReportedLanguages
} from './browser-identity'
import { addRoute, type RouteRuleInput } from './route-rules'
import { learnSearchTemplate, sanitizeProbe } from './site-search'
import { partitionViolations, planPartitions } from './session-partition'
import { SiteSearchStore } from './site-search-store'

// Where the app keeps its own files, decided by the rule in user-data-override.ts and applied here, before
// any store is constructed. The default is explicit rather than Electron's: that default follows how the
// process was started, so `electron .` and `electron out/main/index.js` used two profiles for one product.
const userData = userDataDecision({ env: process.env, isPackaged: app.isPackaged })
app.setName('Aster')
const profilePath = userData.path ?? defaultProfilePath(app.getPath('appData'))
mkdirSync(profilePath, { recursive: true })
app.setPath('userData', profilePath)
// The two refusals are said out loud: whoever set the variable believes it worked, and a silent refusal is
// the same shape as a silent success.
if (userData.reason === 'packaged') console.warn('[userdata] ASTER_USER_DATA ignored: this build is packaged')
if (userData.reason === 'blank') console.warn('[userdata] ASTER_USER_DATA is blank; using the default profile')

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'aster',
    privileges: { standard: true, secure: true, supportFetchAPI: true }
  },
  // Icons are served to both the shell and the internal pages from one scheme. `standard` gives them
  // an origin, `secure` keeps a shell that is itself secure from refusing them, and the fetch
  // privilege lets a page's `<img>` load without a second protocol registration per session.
  {
    scheme: ICON_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true }
  }
])

/**
 * What `session.json` holds. The parser and serializer live in `shared/tab-session.ts` so the migration
 * from the url-only format is testable without an Electron window; this type is the main process's view.
 */
type SessionFile = SessionWindows

/**
 * One window and the things that must die with it.
 *
 * `browser` is the window's tab model. It is stored beside the window rather than in a second map so
 * the registry's kind and the manager can never disagree about which window they describe.
 */
interface WindowContext {
  readonly kind: WindowKind
  readonly win: BrowserWindow
  browser: BrowserManager
  /** A private window's own in-memory session; null for every other kind. */
  readonly privateSession: Electron.Session | null
  /** The window's keyboard binding; disposed with the window. */
  shortcuts: ShortcutBinding | null
  /** Remembered for the frame's first restore; `openInitial` consumes it once. */
  snapshot: SessionSnapshot | null
  /** Set before a deliberate destroy, so the close handler runs once. */
  closing: boolean
}

/**
 * Every window by kind. `regular()` is the enumeration extensions, agent tools, activity and the
 * session file use; private and Little windows are absent from it by construction.
 */
const windows = new WindowRegistry<WindowContext>()
/** The primary regular window and its manager, kept for the parts of the app that still have one boss. */
let mainWindow: BrowserWindow | null = null
/** Rebuilds the application menu when a state it renders changes (the recording row's label). */
let refreshAppMenu: (() => void) | null = null
let browser: BrowserManager | null = null
/** The regular windows as the agent, remote access and activity see them. Created with the first window. */
let browserRouter: BrowserRouter | null = null
/** The last normal bounds per regular window, written together like the sessions. */
const windowStateByWindow = new Map<number, WindowState>()
/** Private windows' sessions, so proxy changes reach them and closing can clear them. */
const privateWindowSessions = new Map<number, Electron.Session>()
/** The activity database migrates once per process, after the first frame, not once per window. */
let migrationStarted = false
let agent: AgentHost | null = null
/** Proposals and their undo, per window. See `OrganizeSessions`. */
const organizeSessions = new OrganizeSessions()
/** The running agent's visible step, shared by every window's dock and edge. */
const agentRun = new AgentRunTracker()
/** The agent's two system notes. Enabled by default; a future setting can turn them off. */
const agentNotifications = new AgentNotifications(() => attentionCopy(pageLanguage()))
/** The tabs the last run opened, waiting under its reply. */
let runTabsOffer: RunTabsOffer | null = null
/** The selection result cards' state; constructed in bootstrap where a model turn can be answered. */
let selectionCards: SelectionCards | null = null
let settings: SettingsStore | null = null
/** The language every generated page is drawn in: the same setting the renderer uses. */
const pageLanguage = (): PageLanguage =>
  resolvePageLanguage(settings?.getLanguage() ?? 'system', app.getLocale())
let history: HistoryStore | null = null
/** Site icons: bytes on disk, served through `ICON_SCHEME`. Created once the app is ready. */
let favicons: FaviconStore | null = null
/**
 * The rows a clear removed, kept for one undo.
 *
 * One slot per list, not a general history: the undo lives next to the message for five seconds, so
 * the only snapshot that can still be used is the most recent one. Keeping more would be a second
 * history nobody asked for - and the timer below is what stops even this one outliving its toast.
 */
const CLEAR_UNDO_MS = 5_000
const undoTimers = {
  set: (callback: () => void, ms: number): unknown => setTimeout(callback, ms),
  clear: (handle: unknown): void => clearTimeout(handle as NodeJS.Timeout)
}
const clearedDownloads = new UndoSnapshot<DownloadRecord>(CLEAR_UNDO_MS, undoTimers)
const clearedActivity = new UndoSnapshot<ActivityEntry>(CLEAR_UNDO_MS, undoTimers)
let siteSearch: SiteSearchStore | null = null
/** Settings › Agent › Web search: the chosen service and its keys, in a 0600 file of its own. */
let search: SearchStore | null = null
/**
 * The session page content loads in. Resolved lazily, and that is not tidiness: `session.defaultSession` throws
 * unless the app is ready, and this module runs at import time. Assigning it here made every launch of the
 * packaged app fail with "Session can only be received when app is ready" - a dialog before the window, and
 * no test noticed because the suite runs in node, where there is no ready phase at all.
 */
let webSession: Electron.Session | null = null
const pageSession = (): Electron.Session => webSession ?? electronSession.defaultSession
/**
 * The two handlers that answer `aster://` and the icon scheme, assigned during `bootstrap()`.
 *
 * They live behind these names because the protocols belong to a **session**, and a tab does not always
 * browse in the default one: a profile's tab runs in its own partition, a private window in an in-memory
 * one, a split layout in the web partition. `protocol.handle` on the default session answers none of
 * those - the tab then gets an ERR_UNKNOWN_URL_SCHEME and paints a white page, which looks exactly like a
 * renderer bug and is not one.
 */
let serveInternalRequest: ((request: Request) => Promise<Response>) | null = null
let serveIconRequest: ((request: Request) => Promise<Response>) | null = null
/** Sessions already served; a second `protocol.handle` for one scheme throws, and every call is a no-op. */
const protocolSessions = new WeakSet<Electron.Session>()

/**
 * Serve the app's own pages in `target`.
 *
 * Called for every session a tab can be created in, before that session loads anything: the default one at
 * bootstrap, the page session (a partition in a split layout), the shared private session, each private
 * window's own in-memory session, and each profile's partition as it is made. Registering on the default
 * session alone is the bug this exists to prevent.
 */
function installInternalProtocols(target: Electron.Session): void {
  if (protocolSessions.has(target)) return
  const page = serveInternalRequest
  const icon = serveIconRequest
  if (page === null || icon === null) throw new Error('the internal protocol handlers are not installed yet')
  protocolSessions.add(target)
  target.protocol.handle('aster', page)
  target.protocol.handle(ICON_SCHEME, icon)
}
let skills: SkillsStore | null = null
let market: SkillMarket | null = null
let suggestions: SkillSuggestions | null = null
let permissions: PermissionStore | null = null
/**
 * Extension support. `extensionError` is non-null when the library could not start: the settings page
 * shows it rather than an empty list, because "no extensions" and "extensions do not work" are
 * different facts and only one of them is the user's to fix by installing something.
 */
let extensions: ExtensionManager | null = null
/** The page session's partition name when the layout is split; null on the shared default session. */
let webSessionPartition: string | null = null
/**
 * chrome.declarativeNetRequest for the browsing session. `beforeRequest` is called from the
 * ad-blocker's hook: Electron allows one listener per webRequest event, so the two compose there
 * rather than registering twice.
 */
let dnr: DnrManager | null = null
let extensionShims: ExtensionShims | null = null
let extensionError: string | null = null
/** A store install that was allowed and has not reported back yet. */
let installingExtension: { id: string; name: string } | null = null
/** An install waiting for an answer from the shell, by prompt id. */
const pendingExtensionPrompts = new Map<string, (allowed: boolean) => void>()

/**
 * The `isFile` answer the launcher gets: a real file, never a directory.
 *
 * `existsSync` answers yes for a directory too, so a second-instance argv that still carried `.` (the
 * app path) turned into a `file:///…/aster` target and opened a Little Window on Chromium's
 * "file not found" page. A directory is not a page; ignoring it and saying so is the whole repair on
 * this side - the argv side is what stops `.` from being there in the first place.
 */
const isOpenableFile = (candidate: string): boolean => {
  const kind = classifyPath(candidate)
  if (kind === 'directory') console.warn(`[launch] ignoring ${candidate}: a directory is not a page`)
  return kind === 'file'
}

/**
 * Whether this process is the one that owns the app.
 *
 * A process that loses the lock has one job: `requestSingleInstanceLock` has already handed its argv to
 * the owner, which opens the link. It must then go away. `app.quit()` here did not do that - the ready
 * event still arrived, a second copy of every service started, and the process was measured still
 * running 91.7s later, once per link the person opened. So the exit happens in `whenReady`, explicitly,
 * and `bootstrap()` is never called without the lock.
 */
const gotSingleInstance = app.requestSingleInstanceLock()

/** The user's key changes, read once at startup and replaced on save. */
let keyOverrides: KeyOverrides = {}
let zoomStore: ZoomStore | null = null
let toolbarStore: ToolbarStore | null = null
let bookmarks: BookmarkStore | null = null
let downloads: DownloadStore | null = null
/** Media: per-tab finds, the tools that fetch streams, and the grants that skip a repeated card. */
let mediaManager: MediaManager | null = null
/**
 * Network evidence: one buffer per tab, in memory only.
 *
 * One instance for the process, because a tab id is process-wide; each window's manager hands it the
 * webContents when that window makes a tab. It exists before any window, so the sink is never missing.
 */
const networkLog = new NetworkLog()
/**
 * The `DownloadItem` behind a running row. The store keeps plain data; cancel needs the live object,
 * and the page is an `aster://` document with no other way to reach it.
 */
const liveDownloads = new Map<string, DownloadItem>()
/** The row the next `will-download` belongs to, when an extension started it (see startExtensionDownload). */
let pendingDownloadId: string | null = null

/**
 * Start a download an extension asked for, as the browser's own session, and name the row in advance.
 * The `will-download` handler otherwise generates an id it would have no way to report back: the
 * event carries no correlation id, so the row id is created here and consumed there.
 */
function startExtensionDownload(url: string): string | null {
  if (!/^https?:/i.test(url)) return null
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  pendingDownloadId = id
  try {
    pageSession().downloadURL(url)
  } catch {
    pendingDownloadId = null
    return null
  }
  return id
}
/** Paths chosen in this session but not yet on disk, so two parallel downloads cannot pick the same name. */
const reservedDownloadPaths = new Set<string>()

/**
 * One download list for the whole browser, fed by every profile's session.
 *
 * Downloads are deliberately not per profile: a file lands in one folder on this computer, and the
 * downloads page is where a person looks for it regardless of which space started it. Attaching the
 * listener per session is what makes that true; the listener body is one function so a profile's session
 * cannot drift into a second, differently shaped row.
 */
function installDownloadListener(browsingSession: Electron.Session): void {
  browsingSession.on('will-download', (_event, item) => {
    // An extension's `downloads.download` names the row before the item exists; anything else gets a
    // fresh id. One pending id, consumed once, is enough because the call is synchronous with the event.
    const id = pendingDownloadId ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    pendingDownloadId = null
    // The system Downloads folder, and no save-as dialog: the event handler is the only place
    // `setSavePath` can be called before Electron asks, and asking is the thing being avoided.
    // `safeSavePath` is what stops the server's filename from choosing a directory.
    const saveTarget = safeSavePath(app.getPath('downloads'), item.getFilename(), (candidate) =>
      existsSync(candidate) || reservedDownloadPaths.has(candidate)
    )
    reservedDownloadPaths.add(saveTarget)
    item.setSavePath(saveTarget)

    const row: DownloadRecord = {
      id,
      filename: safeDownloadName(item.getFilename()),
      url: item.getURL(),
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      state: 'running',
      path: '',
      startedAt: Date.now()
    }
    liveDownloads.set(id, item)
    downloads?.upsert(row)
    extensionShims?.downloadsChanged()
    item.on('updated', (_event, state) => {
      downloads?.update(id, {
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        state: stateFor(state)
      })
      extensionShims?.downloadsChanged()
    })
    item.once('done', (_event, state) => {
      liveDownloads.delete(id)
      reservedDownloadPaths.delete(saveTarget)
      const final = stateFor(state)
      downloads?.update(id, {
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        // A cancel the user asked for is not the same fact as a download the server cut off, even
        // though Electron reports both as `cancelled`. The page should not call the user's own click
        // a failure.
        state: final === 'failed' && cancelledByUser.has(id) ? 'interrupted' : final,
        path: state === 'completed' ? item.getSavePath() : ''
      })
      cancelledByUser.delete(id)
      extensionShims?.downloadsChanged()
      // One toast per arrival, not a row update nobody is looking at: a download belongs to the
      // browser, and the person who started it is usually reading another page by the time it lands.
      if (final === 'done') broadcast({ type: 'ux', notice: { kind: 'download-done', name: row.filename } })
    })
  })
}

/** Ids the user cancelled. `cancelled` and "the server dropped it" both arrive as `cancelled`. */
const cancelledByUser = new Set<string>()
let spaces: SpacesStore | null = null
let profiles: ProfileStore | null = null
/** Remote access (Settings › Remote access): the MCP server, the tunnel, and the key. */
let remote: RemoteAccess | null = null
let auditLog: AuditLog | null = null
/**
 * Each non-Default profile's browsing session, made on first use.
 *
 * Default's is `pageSession()`, chosen by the layout plan, and is deliberately not in this map: an
 * install that has never made a profile must reach exactly the session it always did.
 */
const profileSessions = new Map<string, Electron.Session>()
/** A profile's own history, bookmarks and remembered permissions. Default's are the globals above. */
interface ProfileStores {
  history: HistoryStore
  bookmarks: BookmarkStore
  permissions: PermissionStore
}
const profileStores = new Map<string, ProfileStores>()
/** Bucket numbers for the ad-blocker's per-session counters; 0 is the app's browsing session. */
let nextProfileBucket = 1

/** A profile's file, in the place every pre-profile file already was for Default. */
const profileFile = (profileId: string, file: string): string =>
  join(app.getPath('userData'), ...profileDataPath(profileId, file))

/** The profile the space on screen browses in. A removed profile's spaces fall back to Default. */
function activeProfileId(): string {
  const id = spaces?.activeSpace().profileId ?? DEFAULT_PROFILE_ID
  return profiles?.has(id) ? id : DEFAULT_PROFILE_ID
}

/**
 * The session a profile's tabs browse in.
 *
 * A profile that is not there (removed, a stale file) browses in Default rather than in nothing. A new
 * profile's session is set up like the browsing session: the same identity headers, ad-blocking and
 * site-permission handler. Extensions are deliberately not loaded into it this phase.
 */
function profileSessionFor(profileId: string): Electron.Session {
  if (profileId === DEFAULT_PROFILE_ID || profiles?.has(profileId) !== true) return pageSession()
  const made = profileSessions.get(profileId)
  if (made !== undefined) return made
  const madeSession = electronSession.fromPartition(partitionOf(profileId))
  // Its pages are the same aster:// pages Default's are; a partition without the handler shows a white tab.
  installInternalProtocols(madeSession)
  applyBrowserIdentity(madeSession)
  installAdblock(nextProfileBucket++, madeSession, null)
  installSitePermissions(madeSession, profileId)
  installDownloadListener(madeSession)
  mediaManager?.installSession(madeSession)
  const proxy = settings?.getProxy()
  if (proxy !== undefined) void madeSession.setProxy(toElectronProxy(proxy)).catch(() => undefined)
  profileSessions.set(profileId, madeSession)
  console.log(`[profiles] session ${partitionOf(profileId)} ready`)
  return madeSession
}

/** One profile's stores, made on first use; Default's are the ones constructed at startup. */
function storesFor(profileId: string): ProfileStores {
  const id = profiles?.has(profileId) === true ? profileId : DEFAULT_PROFILE_ID
  const cached = profileStores.get(id)
  if (cached !== undefined) return cached
  if (id === DEFAULT_PROFILE_ID) {
    if (history === null || bookmarks === null || permissions === null) {
      throw new Error('the Default profile stores are not ready')
    }
    const made = { history, bookmarks, permissions }
    profileStores.set(id, made)
    return made
  }
  const made: ProfileStores = {
    history: new HistoryStore(profileFile(id, 'history.jsonl')),
    bookmarks: new BookmarkStore(profileFile(id, 'bookmarks.json')),
    permissions: new PermissionStore(profileFile(id, 'permissions.json'))
  }
  profileStores.set(id, made)
  return made
}

const currentStores = (): ProfileStores => storesFor(activeProfileId())

/**
 * Importing from another browser, on this side of the boundary.
 *
 * The import modules know files and formats; this is where the import meets what only this process has:
 * the profile store, the sessions, the per-profile bookmark stores and the extension manager. A source
 * profile's data lands in an Aster profile: the first one into Default, every later one into a profile
 * of its own (item 5 of the import brief), and each non-Default profile gets a space so its opened tabs
 * are reachable again after a switch.
 */
/** `TabGroupColorId` (0 grey, 1 blue, 2 red, 3 yellow, 4 green, 5 pink, 6 purple, 7 cyan, 8 orange). */
const IMPORT_GROUP_COLORS: readonly GroupColorId[] = [
  'slate',
  'sky',
  'rose',
  'amber',
  'leaf',
  'rose',
  'iris',
  'mint',
  'amber'
]

const ARC_SPACE_COLOURS = ['sky', 'mint', 'iris', 'amber', 'rose', 'slate'] as const

/** The source browser's user data root, only when it is actually installed. */
function importSourceRoot(id: ImportSourceId): string | null {
  const browser = browserCatalogue(process.env, process.platform).find((candidate) => candidate.id === id)
  return browser !== undefined && existsSync(join(browser.root, 'Local State')) ? browser.root : null
}

/** A new profile's name that does not collide with an existing one; the source's name is the input. */
function uniqueProfileName(base: string): string {
  const used = new Set((profiles?.list() ?? []).map((profile) => profile.name))
  const trimmed = base.trim() || '导入'
  if (!used.has(trimmed)) return trimmed
  let number = 2
  while (used.has(`${trimmed} ${number}`)) number += 1
  return `${trimmed} ${number}`
}

/** Keep the space's already-saved urls and append the imported ones, rather than replacing the list. */
function rememberImportedTabs(spaceId: string, urls: readonly string[], activeAt: number): void {
  if (urls.length === 0) return
  const existing = spaces?.state().spaces.find((space) => space.id === spaceId)?.tabs ?? []
  const kept = existing.filter((url) => !urls.includes(url))
  const merged = [...kept, ...urls]
  spaces?.remember(spaceId, merged, Math.max(0, kept.length + activeAt))
}

/**
 * Open source windows as this browser's tabs.
 *
 * Chrome's groups become this build's groups (names and colours kept), pinned tabs stay pinned, and the
 * selected tab is selected. The first source window reuses the window on screen when the profile matches;
 * every other one gets a window of its own, because a source window is a window. All tabs are created for
 * the target profile explicitly: a profile is a session, and a tab cannot change session afterwards.
 */
function openSourceWindows(
  sourceWindows: readonly SessionWindow[],
  profileId: string,
  spaceId: string | null
): number {
  let opened = 0
  const spaceUrls: string[] = []
  let spaceActive = 0
  for (const [index, sourceWindow] of sourceWindows.entries()) {
    const reuse = index === 0 && profileId === activeProfileId()
    const context = reuse ? ensureRegularWindow() : openRegularWindow()
    const groupIds = new Map<string, string>()
    const urls: string[] = []
    const tabIds: number[] = []
    for (const tab of sourceWindow.tabs) {
      let groupId = ''
      if (!tab.pinned && tab.group !== undefined) {
        const known = groupIds.get(tab.group.key)
        if (known !== undefined) groupId = known
        else {
          const made = context.browser.createGroup(
            tab.group.title || UNNAMED_GROUP,
            IMPORT_GROUP_COLORS[tab.group.colorIndex] ?? 'sky'
          )
          if (made !== null) {
            groupId = made.id
            groupIds.set(tab.group.key, made.id)
          }
        }
      }
      const created = context.browser.createTab(
        {
          url: tab.url,
          active: false,
          ...(tab.pinned ? { pinned: true } : {}),
          ...(groupId === '' ? {} : { groupId })
        },
        profileId
      )
      urls.push(created.url)
      tabIds.push(created.id)
    }
    const activeIndex = Math.min(Math.max(0, sourceWindow.activeIndex), Math.max(0, tabIds.length - 1))
    const activeTab = tabIds[activeIndex]
    if (activeTab !== undefined) context.browser.activate(activeTab)
    if (sourceWindow === sourceWindows[0]) spaceActive = spaceUrls.length + activeIndex
    spaceUrls.push(...urls)
    opened += tabIds.length
    if (!reuse) {
      context.win.show()
      context.win.focus()
    }
  }
  // One space holds every imported window's urls: remembering per window would leave only the last one.
  if (spaceId !== null && spaceUrls.length > 0) rememberImportedTabs(spaceId, spaceUrls, spaceActive)
  return opened
}

/**
 * Arc's sidebar as spaces: each space's pinned tabs above the divider stay pinned, its Today tabs open
 * below, and the Favorites every space shares open pinned in the first one. The first space reuses the
 * target profile's space when the import made one; the rest become spaces of the same profile.
 */
function openArcSidebar(sidebar: ArcSidebar, profileId: string, spaceId: string | null): number {
  const context = profileId === activeProfileId() ? ensureRegularWindow() : openRegularWindow()
  const arcSpaces = sidebar.spaces.length > 0
    ? sidebar.spaces
    : [{ name: 'Arc', pinned: [], today: sidebar.favorites }]
  let opened = 0
  for (const [index, arcSpace] of arcSpaces.entries()) {
    const made =
      index === 0 && spaceId !== null
        ? { id: spaceId, name: '' }
        : spaces?.create(
            arcSpace.name || `空间 ${index + 1}`,
            ARC_SPACE_COLOURS[index % ARC_SPACE_COLOURS.length] ?? 'sky',
            profileId
          )
    const urls: string[] = []
    const pinned = index === 0 ? [...sidebar.favorites, ...arcSpace.pinned] : arcSpace.pinned
    for (const tab of pinned) {
      const created = context.browser.createTab({ url: tab.url, active: false, pinned: true }, profileId)
      urls.push(created.url)
      opened += 1
    }
    for (const tab of arcSpace.today) {
      const created = context.browser.createTab({ url: tab.url, active: false }, profileId)
      urls.push(created.url)
      opened += 1
    }
    const madeId = made === undefined || made === null ? null : made.id
    if (madeId !== null && urls.length > 0) rememberImportedTabs(madeId, urls, 0)
  }
  if (profileId !== activeProfileId()) {
    context.win.show()
    context.win.focus()
  }
  return opened
}

/** One Aster profile, as the import writes into it. */
function importTargetFor(profileId: string, profileName: string, spaceId: string | null): ImportProfileTarget {
  const stores = storesFor(profileId)
  const isDefault = profileId === DEFAULT_PROFILE_ID
  return {
    profileId,
    profileName,
    session: profileSessionFor(profileId),
    // Extensions are loaded in the browsing session only (Default); another profile gets none, and its
    // extension category is reported skipped rather than copied somewhere they would never run.
    storagePath: isDefault ? pageSession().storagePath : null,
    extensionsPath: isDefault ? join(app.getPath('userData'), 'Extensions') : null,
    historyFile: profileFile(profileId, 'history-imported.jsonl'),
    bookmarks: stores.bookmarks,
    installedExtensionIds: () => new Set((extensions?.list() ?? []).map((row) => row.id)),
    installedExtensionVersion: (id) => extensions?.list().find((row) => row.id === id)?.version,
    loadExtension: (folder) => pageSession().extensions.loadExtension(folder),
    unloadExtension: (id) => pageSession().extensions.removeExtension(id),
    isExtensionLoaded: (id) => pageSession().extensions.getExtension(id) !== null,
    pinExtensions: (ids) => extensions?.pinFirst(ids),
    openWindows: (sourceWindows) => openSourceWindows(sourceWindows, profileId, spaceId),
    openArc: (sidebar) => openArcSidebar(sidebar, profileId, profileId === DEFAULT_PROFILE_ID ? null : spaceId)
  }
}

/**
 * Turn a request into target profiles. The first source profile goes to Default; every later one gets a
 * new profile named after it. Running out of profile slots is a per-profile problem, not a failed run:
 * the other profiles still import, and this one's categories say skipped with the reason.
 */
async function prepareImportProfiles(request: ImportRequest): Promise<PreparedProfile[]> {
  const plan = planTargetProfiles(request.profiles, DEFAULT_PROFILE_ID)
  const prepared: PreparedProfile[] = []
  let createdAny = false
  for (const [index, target] of plan.entries()) {
    const choice = request.profiles[index]
    if (choice === undefined) continue
    const categories = [...choice.categories]
    let profileId = target.targetProfileId ?? DEFAULT_PROFILE_ID
    let profileName = ''
    if (target.kind === 'create') {
      const base = target.profileName
      const pinned =
        choice.targetProfileId === undefined || profiles?.has(choice.targetProfileId) !== true
          ? undefined
          : profiles?.get(choice.targetProfileId)
      const existing =
        pinned ??
        profiles?.list().find((profile) => profile.id !== DEFAULT_PROFILE_ID && profile.name === base)
      const made = existing ?? profiles?.create(uniqueProfileName(base)) ?? null
      if (made === null) {
        prepared.push({
          entry: {
            sourceDir: target.sourceDir,
            targetProfileId: '',
            targetProfileName: base,
            categories
          },
          target: null,
          problem: '配置文件数量已到上限，这一份没有导入。'
        })
        continue
      }
      profileId = made.id
      profileName = made.name
      createdAny = createdAny || existing === undefined
    } else {
      profileName = profiles?.get(profileId)?.name ?? DEFAULT_PROFILE_ID
    }
    // A profile brought before keeps its first space: a retry fills the same place instead of adding a
    // second empty space next to it. Default has no dedicated import space, so its imported tabs go into
    // Default's first space (the one on screen when there is one).
    const existingSpace =
      profileId === DEFAULT_PROFILE_ID
        ? spaces?.state().spaces.find((space) => space.profileId === DEFAULT_PROFILE_ID)
        : spaces?.state().spaces.find((space) => space.profileId === profileId)
    const spaceId =
      existingSpace?.id ?? spaces?.create(profileName, 'sky', profileId).id ?? null
    prepared.push({
      entry: {
        sourceDir: target.sourceDir,
        targetProfileId: profileId,
        targetProfileName: profileName,
        categories
      },
      target: importTargetFor(profileId, profileName, spaceId)
    })
  }
  if (createdAny) broadcast({ type: 'profiles', profiles: profileState() })
  return prepared
}

const importHost = (): ImportHost => ({
  sourceRoot: importSourceRoot,
  prepare: prepareImportProfiles,
  historyImported: () => {
    // The import button promised a result; suggestions for the sites just imported are part of it.
    void suggestions?.learn()
  }
})


/** The settings and space-menu view of the profiles: names, and how many spaces each one has. */
function profileState(): {
  profiles: Array<{ id: string; name: string; createdAt: number; spaceCount: number }>
  defaultProfileId: string
} {
  return {
    profiles: (profiles?.list() ?? []).map((profile) => ({
      ...profile,
      spaceCount: spaces?.countInProfile(profile.id) ?? 0
    })),
    defaultProfileId: DEFAULT_PROFILE_ID
  }
}

/**
 * Delete a profile: its spaces go to Default, its tabs reopen there, and what it kept on disk is cleared.
 *
 * The order matters. The tabs are detached before the profile leaves the list, because they are the only
 * place their urls still exist and the space may not have remembered them yet. The spaces move before
 * the urls reopen, because a tab opened after that must land in Default. The folders go last, after the
 * session has been emptied, because Chromium holds its partition open while any of its pages exist.
 *
 * Default cannot be deleted: it is where every pre-profile file lives and every other profile falls back to.
 */
async function removeProfile(profileId: string): Promise<{ ok: boolean; reason?: string }> {
  if (profileId === DEFAULT_PROFILE_ID) return { ok: false, reason: 'default' }
  if (profiles?.has(profileId) !== true) return { ok: false, reason: 'unknown' }

  const activeWas = spaces?.activeSpace().profileId === profileId
  const detached = browserRouter?.detachProfile(profileId) ?? { urls: [], activeIndex: 0 }
  profiles.remove(profileId)
  spaces?.removeProfile(profileId)
  profileStores.delete(profileId)
  siteDecisionsByProfile.delete(profileId)

  const made = profileSessions.get(profileId)
  profileSessions.delete(profileId)
  if (made !== undefined) {
    try {
      await made.clearData()
    } catch (error) {
      console.warn('[profiles] session data could not be cleared', error)
    }
  }
  for (const parts of [partitionDir(profileId), ['Profiles', profileId]]) {
    try {
      rmSync(join(app.getPath('userData'), ...parts), { recursive: true, force: true })
    } catch (error) {
      // Windows can keep a just-closed Chromium file open for a moment. The profile is gone from every
      // list and every space already; the leftover folder is reported, not hidden.
      console.warn(`[profiles] could not remove ${parts.join('/')}`, error)
    }
  }

  if (activeWas) ensureRegularWindow().browser.reopenUserTabs(detached.urls, detached.activeIndex)
  broadcast({ type: 'profiles', profiles: profileState() })
  return { ok: true }
}

/**
 * Remove what deleted profiles left on disk.
 *
 * The immediate cleanup in `removeProfile` empties the session but Windows can keep a Chromium database
 * open for as long as the process lives, so the partition folder survives that launch. This sweep runs
 * before any profile session is opened: it removes every `Partitions/aster-profile-*` and `Profiles/*`
 * whose id the store no longer lists. A folder that does not belong to a listed profile is exactly the
 * definition of "this profile is gone", so a crash between the two also lands here.
 */
function sweepRemovedProfileFiles(): void {
  const known = new Set((profiles?.list() ?? []).map((profile) => profile.id))
  const userData = app.getPath('userData')

  const partitions = join(userData, 'Partitions')
  if (existsSync(partitions)) {
    for (const entry of readdirSync(partitions, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const name = entry.name.toLowerCase()
      const prefix = 'aster-profile-'
      if (!name.startsWith(prefix)) continue
      const id = name.slice(prefix.length)
      if (known.has(id)) continue
      try {
        rmSync(join(partitions, entry.name), { recursive: true, force: true })
        console.log(`[profiles] removed orphaned partition ${entry.name}`)
      } catch (error) {
        console.warn(`[profiles] could not remove orphaned partition ${entry.name}`, error)
      }
    }
  }

  const own = join(userData, 'Profiles')
  if (existsSync(own)) {
    for (const entry of readdirSync(own, { withFileTypes: true })) {
      if (!entry.isDirectory() || known.has(entry.name)) continue
      try {
        rmSync(join(own, entry.name), { recursive: true, force: true })
        console.log(`[profiles] removed orphaned data folder ${entry.name}`)
      } catch (error) {
        console.warn(`[profiles] could not remove orphaned data folder ${entry.name}`, error)
      }
    }
  }
}



let scheduled: ScheduledStore | null = null
/** The skill habits' clock: created with the agent, null until bootstrap. */
let skillScheduleRunner: SkillScheduleRunner | null = null
/** Sign-in tracking: rows, scans, renewals and the settings list. Null until bootstrap. */
let signIns: SignIns | null = null
let activity: ActivityStore | null = null
let activityRuntime: ActivityRuntime | null = null
let recorder: SkillRecorderSession | null = null

/** Publish the offer only when it changes; a redraw per tool call would restart the renderer's state. */
function setRunTabsOffer(offer: RunTabsOffer | null): void {
  if (offer === null && runTabsOffer === null) return
  runTabsOffer = offer
  broadcast({ type: 'runTabs', offer })
}

/** After a reply: the tabs its run opened that are still the agent's, still open, and not pinned. */
function offerRunTabs(state: AgentState): void {
  const opened = new Set(agentRun.openedTabs())
  const candidates = (browserRouter?.listTabs() ?? []).map((tab) => ({
    id: tab.id,
    openedByRun: opened.has(tab.id),
    pinned: tab.pinned === true,
    agent: tab.agent
  }))
  const tabIds = offerTabIds(candidates)
  const reply = [...state.messages].reverse().find((message) => message.role === 'assistant' && message.text.trim() !== '')
  setRunTabsOffer(reply !== undefined && tabIds.length > 0 ? { replyId: reply.id, tabIds } : null)
}

/**
 * A reply that took long enough to be worth interrupting someone for. The window is the one the
 * conversation is drawn in; its click brings that window to the front with the agent panel open.
 */
function notifyFinished(startedAt: number, state: AgentState): void {
  const entry = windows.mostRecentRegular()
  if (entry === null) return
  const reply = [...state.messages].reverse().find((message) => message.role === 'assistant' && message.text.trim() !== '')
  const firstUser = state.messages.find((message) => message.role === 'user')
  const task = state.chatName !== undefined && state.chatName !== 'New chat' ? state.chatName : firstLine(firstUser?.text ?? '')
  agentNotifications.finished({
    ms: Date.now() - startedAt,
    window: entry.value.win,
    task,
    body: firstSentence(reply?.text ?? ''),
    show: () => {
      const win = entry.value.win
      if (win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      sendTo(entry.value, { type: 'agentShow' })
    }
  })
}

function firstLine(text: string): string {
  const line = text.split('\n')[0]?.trim() ?? ''
  return line.length > 60 ? `${line.slice(0, 59)}…` : line
}

function createWindow(options: {
  kind: WindowKind
  state?: WindowState
  snapshot?: SessionSnapshot | null
  requested?: { width?: number; height?: number }
}): WindowContext {
  const kind = options.kind
  const savedState = options.state ?? { ...DEFAULT_WINDOW_STATE }
  // A Little Window is centred on the display under the pointer; a regular or private window returns
  // where it last was, and the OS places a new one when there is no remembered position.
  const little =
    kind === 'little'
      ? littleWindowBounds(
          screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
          options.requested
        )
      : null
  const frameBounds = little ?? {
    width: savedState.width,
    height: savedState.height,
    ...(savedState.x === undefined || savedState.y === undefined ? {} : { x: savedState.x, y: savedState.y })
  }
  // A private window's shell and its pages share one in-memory session: a different session for the
  // chrome would write its storage to disk while the page it shows claimed to be private.
  const privateSession =
    kind === 'private' ? inMemorySessionFor(privatePartitionFor(randomUUID())) : null
  if (privateSession !== null) installInternalProtocols(privateSession)

  const win = new BrowserWindow({
    ...frameBounds,
    minWidth: kind === 'little' ? 320 : 1060,
    minHeight: kind === 'little' ? 240 : 640,
    show: false,
    frame: false,
    backgroundColor: '#f5f5f5', // colour-literal:ok #f5f5f5 --backboard: the window paints before any stylesheet; the light board is neutral near-white
    title: 'Aster',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      ...(privateSession === null ? {} : { session: privateSession })
    }
  })

  let context: WindowContext
  /** The card this window is showing, so its notification goes when the card does. */
  let shownCard: PermissionCard | null = null
  let manager!: BrowserManager

  manager = new BrowserManager(
    win,
    (event) => {
      sendTo(context, event)
      // Extensions see regular windows only. A private or Little window never reaches this branch.
      if (event.type === 'tabs' && kind === 'regular') extensionShims?.groupsChanged(event.groups ?? [])
    },
    settings?.get().agentTabLimit ?? 20,
    // A private or Little window writes no history and no activity: the sink is absent, not called and
    // filtered later, so there is no path on which one could be recorded.
    kind === 'regular'
      ? (visit) => {
          const stores = storesFor(visit.profileId)
          stores.history.append(visit)
          // A visit is what keeps a sliding sign-in alive, and a login just now is what puts a site
          // on the list. Agent tabs are excluded: the agent's own navigation is not the person's use.
          if (visit.owner === 'user') signIns?.visited(visit.url, visit.title)
          if (visit.profileId === DEFAULT_PROFILE_ID) {
            extensionShims?.visited({
              id: '',
              title: visit.title,
              url: visit.url,
              visitedAt: Date.now(),
              ...(visit.owner === undefined ? {} : { owner: visit.owner })
            })
          }
        }
      : undefined,
    permissions ?? undefined,
    (card) => {
      const previous = shownCard
      shownCard = card
      // The question that just left the screen is answered as far as the page is concerned, and the
      // one arriving asks. Both are the state machine's own events, not a state written around it.
      if (previous !== null) {
        if (previous.tabId !== undefined) manager.applyPresence(previous.tabId, 'input:answer')
        agentNotifications.discard(previous.tabId ?? 0)
      }
      sendTo(context, { type: 'permission', card })
      if (card !== null) {
        const tabId = card.tabId ?? manager.activeTab()?.id
        if (tabId !== undefined) {
          if (card.tabId !== undefined) manager.applyPresence(card.tabId, 'input:request')
          const tab = manager.getTab(tabId)
          const site = card.site ?? hostOf(card.url ?? '') ?? tab?.title ?? ''
          agentNotifications.needsYou({
            tabId,
            window: win,
            site,
            body: card.summary,
            on: true,
            show: () => {
              if (win.isDestroyed()) return
              if (win.isMinimized()) win.restore()
              manager.activate(tabId)
              win.show()
              win.focus()
              // The card is still waiting in main; putting it back on screen is all a click may do.
              sendTo(context, { type: 'permission', card })
            }
          })
        }
      }
    },
    kind === 'regular' ? (entry) => activity?.append(entry) : undefined,
    // Read at call time, not copied: a pin added in the settings page has to protect its tab immediately,
    // and a snapshot taken at startup would keep protecting the tabs that used to be pinned.
    () => spaces?.state().pins.map((pin) => pin.url) ?? []
  )
  context = {
    kind,
    win,
    browser: manager,
    privateSession,
    shortcuts: null,
    snapshot: options.snapshot ?? null,
    closing: false
  }
  manager.setMediaWatch(
    (tabId, webContents, title) => mediaManager?.watchTab(tabId, webContents, title),
    (tabId, title) => mediaManager?.setTabTitle(tabId, title)
  )
  manager.setNetworkLog(networkLog)
  windows.add(win.id, kind, context)
  if (kind === 'regular') windowStateByWindow.set(win.id, savedState)
  if (privateSession !== null) {
    privateWindowSessions.set(win.id, privateSession)
    applyBrowserIdentity(privateSession)
    installPrivateSitePermissions(privateSession)
  }

  // Kept at the last normal bounds, so maximizing and restoring within the session does not shrink the
  // window each time; `getNormalBounds` is the source while maximized, and this is its last answer.
  let normalBounds: { width: number; height: number; x?: number; y?: number } = {
    width: savedState.width,
    height: savedState.height,
    ...(savedState.x === undefined || savedState.y === undefined ? {} : { x: savedState.x, y: savedState.y })
  }
  let stateReady = false
  let stateTimer: NodeJS.Timeout | undefined
  const rememberNow = (): void => {
    clearTimeout(stateTimer)
    stateTimer = undefined
    if (kind !== 'regular' || !stateReady || win.isDestroyed()) return
    const fullscreen = win.isFullScreen()
    const maximized = !fullscreen && win.isMaximized()
    if (!fullscreen && !maximized) normalBounds = win.getBounds()
    windowStateByWindow.set(win.id, { ...normalBounds, maximized, fullscreen })
    writeWindowStateList()
  }
  const rememberSoon = (): void => {
    clearTimeout(stateTimer)
    stateTimer = setTimeout(rememberNow, 400)
  }

  win.once('ready-to-show', () => {
    win.show()
    // Full screen first: `maximize` on a full-screen window is a no-op at best, and the two flags are
    // separate facts - a window left full screen must not come back merely maximized.
    if (kind === 'regular' && savedState.fullscreen) win.setFullScreen(true)
    else if (kind === 'regular' && savedState.maximized) win.maximize()
    stateReady = true
    // After the first frame, not before: creating the database measures 138 ms, and on the startup path that is a
    // slower launch rather than a background job. The store's constructor opens nothing, so this is the first
    // moment any activity file is touched.
    if (!migrationStarted) {
      migrationStarted = true
      activity?.startMigration()
    }
  })
  win.on('focus', () => windows.touch(win.id))
  if (kind === 'regular') {
    win.on('resize', rememberSoon)
    win.on('move', rememberSoon)
    win.on('maximize', () => {
      rememberSoon()
      sendTo(context, { type: 'window', maximized: true })
    })
    win.on('unmaximize', () => {
      rememberSoon()
      sendTo(context, { type: 'window', maximized: false })
    })
    win.on('enter-full-screen', rememberSoon)
    win.on('leave-full-screen', rememberSoon)
  }
  win.on('closed', () => {
    windows.remove(win.id)
    windowStateByWindow.delete(win.id)
    context.shortcuts?.dispose()
    if (privateSession !== null) {
      privateWindowSessions.delete(win.id)
      // Electron has no "destroy this session": clearing is the observable part of the promise, and
      // the partition having no `persist:` prefix is what guarantees nothing was written.
      void privateSession.clearStorageData().catch(() => undefined)
      void privateSession.clearCache().catch(() => undefined)
    }
    if (mainWindow === win) {
      const next = windows.mostRecentRegular()
      mainWindow = next?.value.win ?? null
      browser = next?.value.browser ?? null
    }
  })
  win.on('close', (event) => {
    if (context.closing) return
    event.preventDefault()
    context.closing = true
    rememberNow()
    context.browser.close()
    win.destroy()
  })

  // Claim the keys here, before any page can swallow them: a renderer-side listener runs after the
  // page has seen the event, so Ctrl+W would close the tab and the page would act on it too.
  // Disposed with the window - a listener left holding a destroyed webContents throws on the next
  // keystroke, and the crash happens somewhere unrelated to the cause.
  // A Little Window has one button and no browser keys; giving it the table would send every shortcut
  // into a renderer that has no tabs to act on.
  if (kind !== 'little') {
    const quitHold = new QuitHold({
      warn: (shown) => sendTo(context, { type: 'quit', warning: shown }),
      quit: () => app.quit(),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout)
    })
    // A window that loses the keyboard cannot hear the key come up; treating that as a release is what
    // stops the warning outliving the gesture and the timer quitting after the user looked away.
    win.on('blur', () => quitHold.release())
    context.shortcuts = registerShortcuts(win, ACTIONS, keyOverrides, (id, phase) => {
      if (id !== 'app:quit') return false
      // The menu's Quit and the palette's row quit at once; this branch is only the key. With the warning
      // switched off, the key is that same deliberate choice.
      if (settings?.getBehaviour().warnBeforeQuit !== true) {
        if (phase === 'down') app.quit()
        return true
      }
      if (phase === 'down') quitHold.press()
      else quitHold.release()
      return true
    })
    // Tabs are WebContentsViews, and a view sees keys only through this window's binder.
    manager.setShortcutBinder(context.shortcuts)
  }

  // Two links in the shell (the market's source, the update feed) ask for a new window. Electron's
  // default would open a second BrowserWindow that inherits this window's webPreferences - including
  // the preload bridge - and hand `window.aster` to whatever site the link names. The same routing as
  // a page's link keeps one navigation model and one trust boundary.
  win.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) handleWindowOpen(context, details.url, details.disposition)
    return { action: 'deny' }
  })

  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    const base = devUrl.endsWith('/') ? devUrl : `${devUrl}/`
    void win.loadURL(kind === 'little' ? new URL('little.html', base).toString() : base)
  } else {
    void win.loadFile(join(__dirname, kind === 'little' ? '../renderer/little.html' : '../renderer/index.html'))
  }

  return context
}

/** Build the one application menu; a row acts on the focused window, and the recorder row is current. */
function installAppMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildAppMenuTemplate({
        run: (id) => {
          const win = BrowserWindow.getFocusedWindow() ?? mainWindow
          if (win !== null && !win.isDestroyed()) win.webContents.send(ACTION_EVENT, id)
        },
        recording: () => recorder?.handle('state').recording === true,
        language: pageLanguage()
      }) as unknown as Electron.MenuItemConstructorOptions[]
    )
  )
}

/** The window a renderer's IPC came from, if it is one of ours. */
function contextOfWindow(win: BrowserWindow | null): WindowContext | null {
  if (win === null) return null
  return windows.get(win.id)?.value ?? null
}

function contextOfEvent(event: Electron.IpcMainInvokeEvent): WindowContext | null {
  return contextOfWindow(BrowserWindow.fromWebContents(event.sender))
}

/**
 * The manager that owns a page's webContents.
 *
 * Page-originated messages (selection, link hover, page commands) arrive from a tab view, not from a
 * window's shell, so the sender has no window kind to read. Tab ids are process-wide, and the view is
 * looked up across every window; private and Little pages are included because they can be the page
 * a person is selecting text in.
 */
function managerOfContents(contentsId: number): BrowserManager | null {
  for (const entry of windows.all()) {
    if (entry.value.browser.tabIdOfWebContents(contentsId) !== null) return entry.value.browser
  }
  return browser
}

/** The manager that owns a tab id, across every window kind. */
function managerOfTab(tabId: number): BrowserManager | null {
  for (const entry of windows.all()) {
    if (entry.value.browser.getTab(tabId) !== null) return entry.value.browser
  }
  return browser
}

/** Send one event to one window. A destroyed window is not an error worth reporting. */
function sendTo(context: WindowContext, event: unknown): void {
  if (!context.win.isDestroyed()) context.win.webContents.send('aster:event', event)
}

/** The behaviour setting that decides where a regular window's popup goes. */
const newWindowTarget = (): NewWindowTarget =>
  parseNewWindowTarget(settings?.getBehaviour().newWindowTarget)

/**
 * Where a page's request for a window lands, by the window it came from.
 *
 * A regular window honours the setting; a private window keeps the popup in its own session; a Little
 * Window replaces its single page. The decision itself is pure (`shared/window-model`).
 */
function windowOpenTarget(context: WindowContext, disposition: string): WindowOpenTarget {
  return routeWindowOpen(context.kind, disposition, newWindowTarget())
}

/**
 * The browser manager's half: it answers by window kind and performs nothing. A `tab` lets the manager
 * adopt the page's own contents (so `window.opener` survives); the other answers are carried out by
 * `performWindowOpen` after the manager's popup guard has run.
 */
function decideWindowOpen(context: WindowContext, disposition: string): 'tab' | 'little' | 'same' | 'deny' {
  const target = windowOpenTarget(context, disposition)
  if (target.kind === 'ignore') return 'deny'
  if (target.kind === 'little') return 'little'
  if (target.kind === 'same') return 'same'
  return 'tab'
}

/** Open the page into a Little Window, or replace a Little Window's single page. */
function performWindowOpen(context: WindowContext, kind: 'little' | 'same', url: string): void {
  if (kind === 'little') {
    openLittleWindow(url)
    return
  }
  const active = context.browser.activeTab()
  if (active === null) context.browser.createTab({ url, active: true })
  else context.browser.navigate(active.id, url)
}

/** The shell's half (market/update links): there is no page to adopt, so a tab is made directly. */
function handleWindowOpen(context: WindowContext, url: string, disposition: string): void {
  const target = windowOpenTarget(context, disposition)
  if (target.kind === 'tab') {
    context.browser.createTab({ url, active: target.active })
    return
  }
  const decision = decideWindowOpen(context, disposition)
  if (decision === 'little' || decision === 'same') performWindowOpen(context, decision, url)
}

/** The first tabs a window shows: a saved snapshot for regular windows, one page otherwise. */
function openInitial(context: WindowContext, snapshot?: SessionSnapshot | null): void {
  const saved = snapshot ?? context.snapshot
  context.snapshot = null
  if (context.kind === 'regular') {
    context.browser.restore(saved?.tabs ?? [], saved?.activeIndex ?? 0, saved?.groups ?? [])
    return
  }
  const first = saved === null || saved === undefined ? '' : saved.tabs[saved.activeIndex]?.url ?? saved.tabs[0]?.url ?? ''
  context.browser.createTab(first === '' ? { active: true } : { url: first, active: true })
}

/**
 * Reconcile restored tabs after the agent process can name its live chats.
 *
 * This is intentionally after `restore()`: the saved owner is only historical data until the live
 * agent answers with its own chat list and pid. The external set is empty at startup because an MCP
 * session cannot survive the process; a restored `external:` tab is therefore an orphan, while a
 * session that is live now is added to the set below.
 */
async function reconcileRestoredTabOwners(): Promise<void> {
  const host = agent
  if (host === null) return
  const owners = await host.liveTabOwners()
  const live = new Set([...owners, ...(remote?.liveTabOwners() ?? [])])
  for (const entry of windows.regular()) entry.value.browser.reconcileOwners(live)
}

/** Write every regular window's snapshot together; `activeWindow` is where the keyboard was. */
function writeSessionsNow(): void {
  const regular = windows.regular()
  const snapshots = regular.map((entry) => entry.value.browser.sessionState())
  const focused = contextOfWindow(BrowserWindow.getFocusedWindow())
  const focusedIndex = focused === null ? -1 : regular.findIndex((entry) => entry.id === focused.win.id)
  const primaryIndex = mainWindow === null ? -1 : regular.findIndex((entry) => entry.value.win === mainWindow)
  const activeWindow = focusedIndex !== -1 ? focusedIndex : primaryIndex
  writeSession({ windows: snapshots, activeWindow: Math.max(0, activeWindow) })
}

/** A regular window's manager asked to persist: one file, all windows, written now. */
function rememberWindowSession(context: WindowContext): void {
  if (context.kind !== 'regular') return
  writeSessionsNow()
}

/** Apply every per-window source and sink. Called once, right after the manager exists. */
function configureBrowser(context: WindowContext): void {
  const manager = context.browser
  manager.setWebSession(pageSession)
  manager.setProfileSession(profileSessionFor)
  manager.setCurrentProfile(activeProfileId)
  manager.setPermissionStoreSource((profileId) => storesFor(profileId).permissions)
  manager.setBehaviourSource(() => settings?.getBehaviour() ?? BEHAVIOUR_DEFAULTS)
  manager.persistSession = context.kind === 'regular'
  manager.extensionVisible = context.kind === 'regular'
  if (context.kind === 'regular') {
    manager.setSessionSaver(() => rememberWindowSession(context))
    manager.setFaviconSource((pageUrl) => favicons?.urlFor(pageUrl) ?? null)
    manager.setFaviconSink((pageUrl, icons) => {
      void favicons
        ?.record(pageUrl, icons)
        .then((changed) => {
          // Only a new icon redraws the tab list; a declaration already on record changes nothing.
          if (changed) manager.refreshIcons()
        })
        .catch(() => undefined)
    })
    manager.traceSink = (event) => recordActivityTrace(event)
    manager.recordingSink = (url) => recorder?.push({ action: 'go', url })
    // Page capture is installed per window; this is the list that start and stop walk.
    recordingWindows.add(manager)
  } else {
    manager.setSessionSaver(null)
    manager.traceSink = null
    manager.recordingSink = null
    recordingWindows.delete(manager)
  }
  if (context.kind === 'private') {
    const session = context.privateSession
    if (session !== null) {
      manager.defaultPrivate = true
      manager.setPrivateSession(() => session)
    }
  }
  manager.presenceSink = (snapshot) => sendTo(context, { type: 'presence', ...snapshot })
  manager.setUiLanguage(() => pageLanguage())
  manager.setAgentRunSource(() => agentRun.view())
  manager.setTranslateHost(pageTranslateHost)
  manager.agentStopSource = () => {
    void agent?.stop()
  }
  manager.hangSink = (dialog) => sendTo(context, { type: 'hang', dialog })
  manager.windowOpenSink = (url, disposition) => decideWindowOpen(context, disposition)
  manager.windowOpenAct = (kind, url) => performWindowOpen(context, kind, url)
  manager.setShortcutBinder(context.shortcuts)
  if (zoomStore !== null) manager.setZoomStore(zoomStore)
}

/** Make a regular window: the browser's normal surface. */
function openRegularWindow(snapshot?: SessionSnapshot | null, state?: WindowState): WindowContext {
  const context = createWindow({ kind: 'regular', ...(state === undefined ? {} : { state }), snapshot: snapshot ?? null })
  configureBrowser(context)
  if (mainWindow === null || mainWindow.isDestroyed()) {
    mainWindow = context.win
    browser = context.browser
  }
  return context
}

/** A private window: one in-memory session, no extension, no history, no session file. */
function openPrivateWindow(): WindowContext {
  const context = createWindow({ kind: 'private' })
  configureBrowser(context)
  openInitial(context)
  return context
}

/** A Little Window over what the person was doing, centred on the pointer's display. */
function openLittleWindow(url?: string, requested?: { width?: number; height?: number }): WindowContext {
  const context = createWindow({
    kind: 'little',
    snapshot: url === undefined ? null : { tabs: [{ url }], groups: [], activeIndex: 0 },
    ...(requested === undefined ? {} : { requested })
  })
  configureBrowser(context)
  openInitial(context)
  context.win.show()
  context.win.focus()
  return context
}

/** The most recent regular window, creating one when the app is down to private or Little windows. */
function ensureRegularWindow(snapshot?: SessionSnapshot | null): WindowContext {
  const existing = windows.mostRecentRegular()
  if (existing !== null) return existing.value
  const context = openRegularWindow(snapshot ?? null)
  openInitial(context)
  return context
}

/**
 * A link or file from another app: a Little Window over the work in progress, or a foreground tab in
 * the regular window you used last. The same setting decides both, because both are "a new window".
 */
function openFromSystem(url: string): void {
  if (!/^(https?|file):/i.test(url)) return
  if (newWindowTarget() === 'little' && windows.regular().length > 0) {
    openLittleWindow(url)
    return
  }
  if (windows.regular().length === 0) {
    const made = ensureRegularWindow({ tabs: [{ url }], groups: [], activeIndex: 0 })
    made.win.show()
    made.win.focus()
    return
  }
  const regular = ensureRegularWindow()
  regular.browser.createTab({ url, active: true })
  regular.win.show()
  regular.win.focus()
}

/** A Little Window's page into a regular window, then the Little Window closes. */
function moveLittleToRegular(context: WindowContext): boolean {
  if (context.kind !== 'little') return false
  const tab = context.browser.activeTab()
  if (tab === null) return false
  if (windows.regular().length === 0) {
    const made = ensureRegularWindow({ tabs: [{ url: tab.url }], groups: [], activeIndex: 0 })
    made.win.show()
    made.win.focus()
  } else {
    const regular = ensureRegularWindow()
    regular.browser.createTab({ url: tab.url, active: true })
    regular.win.show()
    regular.win.focus()
  }
  if (!context.win.isDestroyed()) context.win.close()
  return true
}

/** A new window from the menu, the palette or Ctrl+N. */
function openNewRegularWindow(): void {
  const context = openRegularWindow()
  openInitial(context)
  context.win.show()
  context.win.focus()
}

/**
 * Apply the proxy to every session, not just the default one.
 *
 * `setProxy` is per session, and a private tab lives in its own partition - so a proxy set on the
 * default session alone is a proxy that the private tab walks around. That is worse than no proxy:
 * the person set it precisely so that the traffic they would not want seen goes through it.
 */
function applyProxyToSessions(proxy = settings?.getProxy()): void {
  if (proxy === undefined) return
  const rules = toElectronProxy(proxy)
  for (const target of [
    electronSession.defaultSession,
    privateSessionFor(),
    ...privateWindowSessions.values(),
    ...profileSessions.values()
  ]) {
    void target.setProxy(rules).catch(() => undefined)
  }
}

/**
 * Site permissions: ask, remember, refuse everything nobody approved.
 *
 * Until this existed nothing answered "may this page use the microphone", which means Electron's default
 * did - a default that changes between versions and that nobody chose. The handler goes on every session,
 * because a handler on one is a handler that a second partition walks around.
 *
 * The question is a system dialog on purpose: it has to be answerable with the app behind another window,
 * and a browser that asks from a panel drawn under the page is asking from where the person cannot see.
 */
const sitePermissionFile = (profileId: string = DEFAULT_PROFILE_ID): string =>
  profileFile(profileId, 'site-permissions.json')

/**
 * Each profile's remembered site decisions, loaded once.
 *
 * A permission is part of what a profile is: "this microphone may be used" said while signed in to a work
 * account must not silently apply to a personal profile, and nothing outside that profile's own pages may
 * grant it. Default's file is the one that existed before profiles, at the same path.
 */
const siteDecisionsByProfile = new Map<string, SitePermissionDecision[]>()

function siteDecisionsFor(profileId: string): SitePermissionDecision[] {
  const cached = siteDecisionsByProfile.get(profileId)
  if (cached !== undefined) return cached
  let loaded: SitePermissionDecision[] = []
  try {
    loaded = sanitizeDecisions(JSON.parse(readFileSync(sitePermissionFile(profileId), 'utf8')))
  } catch {
    loaded = []
  }
  siteDecisionsByProfile.set(profileId, loaded)
  return loaded
}

function writeSitePermissions(profileId: string): void {
  try {
    writeFileSync(
      sitePermissionFile(profileId),
      JSON.stringify({ version: 1, decisions: siteDecisionsFor(profileId) }, null, 2),
      'utf8'
    )
  } catch {
    // A failed write must not turn into a granted permission somewhere else.
  }
}

async function askSitePermission(
  profileId: string | null,
  origin: string,
  permission: SitePermission
): Promise<boolean> {
  const decisions = profileId === null ? [] : siteDecisionsFor(profileId)
  const remembered = decisionFor(decisions, origin, permission)
  if (remembered !== null) return remembered

  const options: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: ['不允许', '允许'],
    defaultId: 0,
    cancelId: 0,
    message: requestText(origin, permission),
    // A private window has no profile to remember in: the checkbox would promise a memory the next
    // window must not have.
    ...(profileId === null ? {} : { checkboxLabel: '记住这个决定', checkboxChecked: false })
  }
  const parent = mainWindow === null || mainWindow.isDestroyed() ? undefined : mainWindow
  const answer = parent === undefined ? await dialog.showMessageBox(options) : await dialog.showMessageBox(parent, options)

  const allowed = answer.response === 1
  if (profileId !== null && answer.checkboxChecked) {
    siteDecisionsByProfile.set(profileId, withDecision(decisions, { origin, permission, allowed, updatedAt: Date.now() }))
    writeSitePermissions(profileId)
  }
  return allowed
}

function installSitePermissions(session: Electron.Session, profileId: string = DEFAULT_PROFILE_ID): void {
  session.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const mapped = mapPermission(permission)
    const requestDetails = details as { requestingUrl?: string; requestingOrigin?: string } | undefined
    const origin = originOf(requestDetails?.requestingUrl ?? requestDetails?.requestingOrigin ?? '')
    // Unmapped and non-web: refused here rather than delegated, because Electron's default for a kind
    // nobody handles is not a decision.
    if (mapped === null || origin === null) {
      callback(false)
      return
    }
    void askSitePermission(profileId, origin, mapped).then((allowed) => callback(allowed), () => callback(false))
  })

  // The synchronous form too: a page can ask without a request being shown (a feature check), and the
  // answer has to come from the same decisions rather than a second, disagreeing source.
  session.setPermissionCheckHandler((_contents, permission, requestingOrigin) => {
    const mapped = mapPermission(permission)
    const origin = originOf(requestingOrigin)
    if (mapped === null || origin === null) return false
    return decisionFor(siteDecisionsFor(profileId), origin, mapped) === true
  })
}

/**
 * Site permissions in a private window.
 *
 * The question is the same, but nothing is remembered: a private window neither reads a profile's
 * decisions nor writes one. A remembered "microphone: yes" from a normal window must not be silently
 * granted to a page somebody opened privately, and a private grant must not outlive the window.
 */
function installPrivateSitePermissions(session: Electron.Session): void {
  session.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const mapped = mapPermission(permission)
    const requestDetails = details as { requestingUrl?: string; requestingOrigin?: string } | undefined
    const origin = originOf(requestDetails?.requestingUrl ?? requestDetails?.requestingOrigin ?? '')
    if (mapped === null || origin === null) {
      callback(false)
      return
    }
    void askSitePermission(null, origin, mapped).then((allowed) => callback(allowed), () => callback(false))
  })
  session.setPermissionCheckHandler(() => false)
}

/**
 * Push the appearance setting into the places painted outside the renderer.
 *
 * `nativeTheme.themeSource` is the switch Electron gives for exactly this: setting it makes
 * `prefers-color-scheme` inside every page report the user's choice, which is what the static pages key
 * their dark block off. `setBackgroundColor` is the other half - the window paints before the renderer
 * has drawn a pixel, and a light board behind a dark app flashes on every launch.
 */
/**
 * The blocker, attached to the network.
 *
 * Until now the engine and its settings existed and nothing on the request path asked either of them
 * anything - the settings page said so in as many words. A rule engine that is not in the way of a
 * request is a list of strings.
 *
 * Rules are compiled once per change, not per request: compiling thousands of lines inside an
 * `onBeforeRequest` handler would put the parser on the critical path of every image on every page.
 */
let adblock: AdblockStore | null = null
/** The public lists, fetched on a schedule while blocking is on. */
let subscriptions: AdblockSubscriptions | null = null
let subscriptionTimers: NodeJS.Timeout[] = []
let compiledFrom = ''
const compiledRulesCache: ReturnType<typeof compileRules> = { rules: [], invalid: [] }
/** Rebuilt when the user's rules or the subscriptions change, never per request. */
let compiledIndex: RuleIndex = indexRules([])
let compiledDirty = true
const blockedCounts = new Map<number, number>()
/** The frame's url per webContents: `firstParty` needs it, and only the first request carries it. */
const frameUrls = new Map<number, string>()

/**
 * The rules in force: the user's own lines plus every enabled subscription, compiled once per change.
 *
 * Subscription rules are indexed by host because EasyList is large and mostly host-scoped; scanning it
 * per request would make the blocker the slowest part of loading a page.
 */
function currentRules(): { rules: ReturnType<typeof compileRules>['rules']; index: RuleIndex } {
  const state = adblock?.get()
  const source = state === undefined ? '' : state.rules.join('\n')
  if (compiledDirty || source !== compiledFrom) {
    compiledRulesCache.rules = compileRules(source).rules
    compiledRulesCache.invalid = []
    compiledFrom = source
    compiledDirty = false
    compiledIndex = indexRules([...compiledRulesCache.rules, ...(subscriptions?.rules() ?? [])])
  }
  return { rules: compiledRulesCache.rules, index: compiledIndex }
}

/** Turn subscription refreshing on with blocking, off without it: off costs no network. */
function syncSubscriptions(): void {
  for (const timer of subscriptionTimers) clearTimeout(timer)
  subscriptionTimers = []
  if (adblock?.get().enabled !== true || subscriptions === null) return
  const first = setTimeout(() => void subscriptions?.refresh(), 60_000)
  const daily = setInterval(() => void subscriptions?.refresh(), 6 * 60 * 60 * 1000)
  first.unref()
  daily.unref()
  subscriptionTimers = [first, daily]
}

/** Blocked requests, across every session bucket. */
function blockedTotal(): number {
  let total = 0
  for (const count of blockedCounts.values()) total += count
  return total
}

/**
 * Present as Chrome, consistently.
 *
 * Three things have to agree, and the reason is a specific rejection rather than a principle: a UA that
 * says Chrome, an Accept-Language list shaped the way Chrome's is, and a `window.chrome.app` that is not
 * the empty stub Electron ships. Google's sign-in reads a Chrome UA with an empty `chrome` object as an
 * embedded browser and refuses it. Two of the three is worse than none, because it looks right.
 *
 * The UA and the header are set once per session; the injected object is per page, which is why it also
 * runs on every navigation - a new document has a new `window`.
 */
/** Per-session header writers, applied by the one network hook (browser identity + extension rules). */
const identityWriters = new Map<Electron.Session, (details: Electron.OnBeforeSendHeadersListenerDetails) => void>()
/**
 * One-shot headers Aster itself needs on a request it starts (a media download's Referer).
 * Chromium drops a header given to `downloadURL`; the session's one request hook is the only place
 * that can put it back, and a rule is consumed by the matching request.
 */
const oneShotRequestHeaders = new WeakMap<Electron.Session, Map<string, Record<string, string>>>()

function addOneShotHeaders(session: Electron.Session, url: string, headers: Record<string, string>): void {
  const rules = oneShotRequestHeaders.get(session) ?? new Map<string, Record<string, string>>()
  rules.set(url, headers)
  oneShotRequestHeaders.set(session, rules)
}

function applyOneShotHeaders(target: Electron.Session, details: Electron.OnBeforeSendHeadersListenerDetails): void {
  const rules = oneShotRequestHeaders.get(target)
  const headers = rules?.get(details.url)
  if (rules === undefined || headers === undefined) return
  rules.delete(details.url)
  for (const [name, value] of Object.entries(headers)) details.requestHeaders[name] = value
}

function applyBrowserIdentity(target: Electron.Session): void {
  const locale = app.getLocale() === '' ? 'zh-CN' : app.getLocale()
  // A build that already is Chrome is left alone: setting the UA on one of those takes its client hints away,
  // which is the opposite of the point. `presentsAsChrome` asks the engine rather than reading a flag, so a
  // future stock Electron that drops its own token is handled without an edit here.
  if (presentsAsChrome(target.getUserAgent())) {
    console.log(`[identity] the engine presents as Chrome already; nothing to set`)
    return
  }
  const userAgent = chromeUserAgent(target.getUserAgent())
  const hints = clientHintHeaders(userAgent)
  // Pages read `navigator.languages` too, and it has to say what the header says. Set here rather than
  // threaded through the injection call: the locale is decided once, the injection happens on every
  // navigation.
  setReportedLanguages(languageTags(locale))
  target.setUserAgent(userAgent, acceptLanguages(locale))
  // Kept as a writer rather than registered here: the session's one onBeforeSendHeaders listener is
  // installed with the network rules, because extension header rules need the same stage and Electron
  // refuses a second listener for an event.
  identityWriters.set(target, (details) => {
    // Only headers, never the whole set: replacing the object would drop cookies, referrers and the origin.
    // Client hints are set here rather than left to Chromium because Chromium's own say "Chromium", and no
    // released Google Chrome reports that brand without also reporting "Google Chrome".
    details.requestHeaders['Accept-Language'] = acceptLanguages(locale)
    for (const [name, value] of Object.entries(hints)) details.requestHeaders[name] = value
  })
  const plan = describeIdentity({
    userAgent: target.getUserAgent(),
    // The session cannot tell us what it sends, so the plan is given the value that is about to be set:
    // reporting a change that was never needed is noise, and reporting none when one is needed is worse.
    acceptLanguage: acceptLanguages(locale),
    hasChromeApp: false,
    namesChromeBrand: false,
    locale
  })
  // The plan, not a boolean: when a login is refused, "which of the three was still wrong" is the only
  // useful fact, and it is gone by the time anybody asks unless it was written down here.
  console.log(`[identity] locale=${locale} changes=${plan.changes.join(',') || 'none'} ua=${plan.userAgent}`)
}

/**
 * The session's network rules: extension DNR first, the built-in blocker only when no extension had an
 * opinion, and the browser-identity headers on the way out.
 *
 * One function installs all four listeners because Electron allows one listener per webRequest event:
 * the identity layer and extension header rules both belong on `onBeforeSendHeaders`, and two
 * registrations would mean the second silently replacing the first.
 */
function installAdblock(bucket: number, target: Electron.Session, extensionRules: DnrManager | null = null): void {
  target.webRequest.onBeforeSendHeaders((details, callback) => {
    applyOneShotHeaders(target, details)
    identityWriters.get(target)?.(details)
    const modified = extensionRules?.requestHeaders(details) ?? null
    callback({ requestHeaders: modified ?? details.requestHeaders })
  })
  target.webRequest.onHeadersReceived((details, callback) => {
    const modified = extensionRules?.responseHeaders(details) ?? null
    callback(modified === null ? {} : { responseHeaders: modified })
  })
  const done = (details: { id: number }): void => extensionRules?.forget(details.id)
  target.webRequest.onCompleted(done)
  target.webRequest.onErrorOccurred(done)

  target.webRequest.onBeforeRequest((details, callback) => {
    if (details.webContentsId !== undefined && details.resourceType === 'mainFrame') {
      frameUrls.set(details.webContentsId, details.url)
    }

    if (protectedFromExtensions(details.url) || (details.frame?.url !== undefined && protectedFromExtensions(details.frame.url))) {
      callback({})
      return
    }

    // Extensions first (their own content blockers are ahead of the browser's): a block or redirect
    // stands, and an allow rule keeps the built-in blocker out of it.
    const extensionAnswer = extensionRules?.beforeRequest(details) ?? null
    if (extensionAnswer !== null) {
      if ('cancel' in extensionAnswer) return callback({ cancel: true })
      if ('redirectURL' in extensionAnswer) return callback({ redirectURL: extensionAnswer.redirectURL })
      if ('allowed' in extensionAnswer) return callback({})
    }

    const state = adblock?.get()
    // Off, or not a web request: let it through without even looking at the rules.
    if (state === undefined || !state.enabled || !judgeable(details.url)) {
      callback({})
      return
    }

    const host = hostOf(details.url)
    const pageUrl = details.webContentsId === undefined ? null : frameUrls.get(details.webContentsId) ?? null
    // An allowlisted site is untouched, including its third-party requests: that is what the setting
    // is for, and a rule that still fires there reads as the allowlist not working.
    if (
      host === null ||
      allowlisted(state.allowlist, host) ||
      (pageUrl !== null && allowlisted(state.allowlist, hostOf(pageUrl)))
    ) {
      callback({})
      return
    }

    const decision = shouldBlockIndexed(currentRules().index, {
      url: details.url,
      resourceType: toEngineType(details.resourceType),
      firstParty: sameSite(host, pageUrl === null ? null : hostOf(pageUrl))
    })

    if (decision.blocked) {
      blockedCounts.set(bucket, (blockedCounts.get(bucket) ?? 0) + 1)
      callback({ cancel: true })
      return
    }
    callback({})
  })
}

function syncThemeSurface(): void {
  const theme = settings?.getAppearance().theme ?? 'system'
  nativeTheme.themeSource = theme
  // One board per theme, each registered on its own line: the exception mechanism is
  // per-line and per-value on purpose, so an edit that changes the colour cannot inherit it.
  const darkBoard = '#0d1420' // colour-literal:ok #0d1420 the dark board, the value [data-theme='dark'] paints
  const lightBoard = '#f5f5f5' // colour-literal:ok #f5f5f5 the light board, the value :root paints
  for (const entry of windows.all()) {
    if (!entry.value.win.isDestroyed()) {
      entry.value.win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? darkBoard : lightBoard)
    }
  }
}

function broadcast(event: unknown): void {
  for (const entry of windows.all()) sendTo(entry.value, event)
}

/** How long an install waits for an answer before it is treated as a refusal. */
const EXTENSION_PROMPT_TIMEOUT_MS = 120_000
const promptTimers = new Map<string, ReturnType<typeof setTimeout>>()
let activeExtensionPrompt: ExtensionPrompt | null = null

/**
 * Run a bookmark mutation and tell extension listeners what changed.
 *
 * The extension listeners belong to Default's session, so only Default's bookmarks produce their events:
 * telling an extension about a row from another profile would hand it a url it cannot otherwise read.
 */
const mutateBookmarks = <T>(profileId: string, work: (store: BookmarkStore) => T): T => {
  const store = storesFor(profileId).bookmarks
  const before = profileId === DEFAULT_PROFILE_ID ? store.list() : []
  const result = work(store)
  if (profileId === DEFAULT_PROFILE_ID) extensionShims?.bookmarksChanged(before)
  return result
}

const extensionState = (): ExtensionState => ({
  available: extensionError === null && extensions !== null,
  error: extensionError,
  list: extensions?.list() ?? [],
  prompt: activeExtensionPrompt,
  installing: installingExtension
})

const broadcastExtensionState = (): void => {
  broadcast({ type: 'extensions', state: extensionState() })
}

/**
 * Ask before an extension is installed, and wait for the shell's answer.
 *
 * A prompt that is never answered becomes a refusal after two minutes: a store install that waits on a
 * closed window would otherwise leave the store page in "installing" for ever, which is the silent
 * hang this codebase treats as a defect. No answer is not a yes.
 */
const askExtensionPrompt = (prompt: ExtensionPrompt): Promise<boolean> =>
  new Promise<boolean>((resolve) => {
    activeExtensionPrompt = prompt
    pendingExtensionPrompts.set(prompt.id, resolve)
    promptTimers.set(
      prompt.id,
      setTimeout(() => settleExtensionPrompt(prompt.id, false), EXTENSION_PROMPT_TIMEOUT_MS)
    )
    broadcastExtensionState()
  })

const settleExtensionPrompt = (id: string, allowed: boolean): void => {
  const resolver = pendingExtensionPrompts.get(id)
  if (resolver === undefined) return
  const timer = promptTimers.get(id)
  if (timer !== undefined) clearTimeout(timer)
  promptTimers.delete(id)
  pendingExtensionPrompts.delete(id)
  if (activeExtensionPrompt?.id === id) activeExtensionPrompt = null
  resolver(allowed)
  broadcastExtensionState()
}

/** The result of an install, for the surface that asked and for anyone watching the list. */
const reportExtensionResult = (result: ExtensionResult): void => {
  broadcast({ type: 'extensionResult', result })
  broadcastExtensionState()
}

/**
 * Extension support for the browsing session, and only that session.
 *
 * A private tab lives in its own session created in `browser-manager.ts`; it is never passed here, no
 * preload is registered on it, and no extension is loaded in it. Chrome's incognito behaves the same
 * way by default, and nothing in this build offers to turn extensions on for a private page.
 */
async function setUpExtensions(): Promise<void> {
  if (browser === null) return
  const target = pageSession()
  const extensionsPath = join(app.getPath('userData'), 'Extensions')
  const manager = new ExtensionManager(
    join(app.getPath('userData'), 'extensions.json'),
    { extensions: target.extensions },
    {
      changed: () => {
        extensionShims?.extensionsChanged()
        broadcastExtensionState()
      },
      removed: () => extensionShims?.extensionsChanged(),
      removeStorePackage: removeStorePackage(target, extensionsPath)
    }
  )
  const shims = new ExtensionShims({
    session: target,
    manager,
    ...(dnr === null ? {} : { dnr: { call: (id, method, args) => dnr!.call(id, method, args) } }),
    bookmarks: () => bookmarks?.list() ?? [],
    addBookmark: (url, title) => bookmarks?.add(url, title) ?? null,
    renameBookmark: (url, title) => bookmarks?.rename(url, title) ?? null,
    removeBookmark: (url) => bookmarks?.remove(url) ?? false,
    history: () => history?.all() ?? [],
    addVisit: (url) => history?.append({ title: '', url }),
    removeVisits: (match) => history?.removeWhere(match) ?? 0,
    clearHistory: () => history?.clear(),
    // A private page's url stays out of extension reach: the closed stack outlives the tab, and an
    // extension listing recently closed tabs is exactly the reader that would otherwise publish it.
    closedTabs: () =>
      (browser?.closedStackSnapshot() ?? [])
        .filter((entry) => !entry.private && entry.profileId === DEFAULT_PROFILE_ID)
        .map((entry) => ({ url: entry.url, title: entry.title, closedAt: entry.closedAt })),
    restoreClosed: (url) => {
      browser?.createTab({ url, active: true })
      browser?.forgetClosed(url)
    },
    tabs: {
      forWebContents: (id) => browser?.tabForWebContents(id) ?? null,
      // Extensions live in Default's session, so they see Default's tabs only. A page from another
      // profile is not a tab an extension may name, list or observe - that isolation is the point.
      list: () =>
        (browser?.listTabs() ?? []).filter(
          (tab) => (tab.profileId ?? DEFAULT_PROFILE_ID) === DEFAULT_PROFILE_ID
        ),
      groups: () => browser?.listGroups() ?? [],
      visible: (id) => browser?.groupVisible(id) ?? false,
      createGroup: (name, color) => browser?.createGroup(name, color) ?? null,
      assignGroup: (ids, groupId) => browser?.assignGroup(ids, groupId) ?? false,
      renameGroup: (id, name) => browser?.renameGroup(id, name) ?? [],
      setGroupColor: (id, color) => browser?.setGroupColor(id, color) ?? [],
      setGroupCollapsed: (id, collapsed) => browser?.setGroupCollapsed(id, collapsed) ?? []
    },
    windowId: () => mainWindow?.id ?? 0,
    ...(settings === null
      ? {}
      : {
          proxy: {
            get: () => settings!.getProxy(),
            set: (next) => {
              const saved = settings!.setProxy(next)
              // Applying on this path too: an extension's choice that only reached the file would
              // look saved and change nothing until the next restart.
              applyProxyToSessions(saved)
              return saved
            }
          }
        }),
    downloads: {
      list: () => downloads?.list() ?? [],
      get: (id) => downloads?.get(id),
      start: (url) => startExtensionDownload(url),
      pause: (id) => {
        const item = liveDownloads.get(id)
        if (item === undefined) return false
        item.pause()
        return true
      },
      resume: (id) => {
        const item = liveDownloads.get(id)
        if (item === undefined) return false
        item.resume()
        return true
      },
      cancel: (id) => {
        const item = liveDownloads.get(id)
        if (item === undefined) return false
        item.cancel()
        return true
      },
      remove: (id) => downloads?.remove(id) ?? false
    }
  })
  extensions = manager
  extensionShims = shims
  // Snapshot before any extension loads, so the first real change is the first event they hear:
  // groups and downloads that already existed are not news to an extension that just started.
  shims.groupsChanged(browser.listGroups(), true)
  shims.downloadsChanged(true)
  if (process.env.ASTER_TEST_HOOKS === '1') {
    // A service worker's console is otherwise invisible in main. Off by default, like every other
    // test hook in this build: it exists so a runtime check can read what an extension printed.
    target.serviceWorkers.on('console-message', (_event, details) => {
      console.log(`[extension-sw] ${details.message}`)
    })
  }
  try {
    const library = await setupExtensionSupport({
      session: target,
      extensionsPath,
      manager,
      shims,
      shimPreload: join(__dirname, '../preload/extension-shims.js'),
      confirm: askExtensionPrompt,
      failed: (result) => {
        installingExtension = null
        reportExtensionResult(result)
      },
      started: (id, name) => {
        installingExtension = { id, name }
        broadcastExtensionState()
      },
      createTab: async (details) => {
        const tab = browser?.createTab({
          ...(details.url === undefined ? {} : { url: details.url }),
          active: details.active ?? true
        })
        const contents = tab === undefined ? null : browser?.webContentsOf(tab.id) ?? null
        if (contents === null || contents === undefined || mainWindow === null) {
          throw new Error('The tab could not be opened.')
        }
        return [contents, mainWindow]
      },
      selectTab: (contents) => {
        const id = browser?.tabIdOfWebContents(contents.id)
        if (id !== null && id !== undefined) browser?.activate(id)
      },
      removeTab: (contents) => {
        const id = browser?.tabIdOfWebContents(contents.id)
        if (id !== null && id !== undefined) browser?.closeTab(id)
      },
      windowOf: (window) => (mainWindow !== null && window === mainWindow ? mainWindow : undefined)
    })
    setExtensionTabs({
      addTab: (contents, window) => library.addTab(contents, window),
      removeTab: (contents) => library.removeTab(contents),
      selectTab: (contents) => library.selectTab(contents),
      tabClosed: () => extensionShims?.closedChanged()
    })
    // The store library loads and unloads extensions by itself (an install from the page, an update):
    // settings has to hear about those, and `chrome.management` listeners get onInstalled/onUninstalled.
    target.extensions.on('extension-loaded', (_event, extension) => {
      // The store library gives no completion callback, so the extension arriving is the completion.
      if (installingExtension !== null && installingExtension.id === extension.id) {
        const name = installingExtension.name
        installingExtension = null
        reportExtensionResult({ code: 'added', name })
      }
      extensionShims?.extensionsChanged()
      broadcastExtensionState()
    })
    target.extensions.on('extension-unloaded', () => {
      extensionShims?.extensionsChanged()
      broadcastExtensionState()
    })
  } catch (error) {
    // Extensions failing to start must not be a browser that will not open; it is said in settings.
    extensionError = error instanceof Error ? error.message : String(error)
    console.error('[extensions] support could not start', error)
  }
  broadcastExtensionState()
}

/** The install target the IPC handlers share: one window, one manager, one Extensions folder. */
const extensionInstallTarget = async (
  work: (target: InstallTarget) => Promise<ExtensionResult>
): Promise<ExtensionState> => {
  if (extensions === null) {
    reportExtensionResult({ code: 'failed', detail: extensionError ?? 'Extensions are not available.' })
    return extensionState()
  }
  const target = {
    manager: extensions,
    session: { extensions: pageSession().extensions },
    extensionsPath: join(app.getPath('userData'), 'Extensions'),
    confirm: askExtensionPrompt,
    window: mainWindow
  }
  try {
    reportExtensionResult(await work(target))
  } catch (error) {
    reportExtensionResult({
      code: 'failed',
      detail: error instanceof Error ? error.message : String(error)
    })
  }
  return extensionState()
}

/**
 * Reload an open generated page after an undo changed what it shows.
 *
 * The page is a static document, so a restored row would otherwise appear only on the next visit.
 * Only the named page is reloaded: reloading the tab in front because an undo happened in the sidebar
 * would throw away a half-filled form on the page the person is actually using.
 */
function reloadInternalPage(prefix: string): void {
  for (const entry of windows.regular()) {
    const manager = entry.value.browser
    for (const tab of manager.listTabs()) {
      if (tab.url.startsWith(prefix)) manager.reload(tab.id)
    }
  }
}

/**
 * Where the window's shape lives, and the two operations the window needs.
 *
 * A separate file from `session.json` on purpose: the session is tabs and groups, and a window's size is
 * not a reason to rewrite the tab list; a corrupt session file must not lose the window's place either.
 */
function windowStatePath(): string {
  return join(app.getPath('userData'), 'window.json')
}

function readWindowStates(): WindowState[] {
  try {
    const file = windowStatePath()
    if (!existsSync(file)) return [{ ...DEFAULT_WINDOW_STATE }]
    return parseWindowStates(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return [{ ...DEFAULT_WINDOW_STATE }]
  }
}

/** Write every regular window's remembered shape, in the registry's order. */
function writeWindowStateList(): void {
  const states = windows.regular().map(
    (entry) => windowStateByWindow.get(entry.id) ?? { ...DEFAULT_WINDOW_STATE }
  )
  try {
    const file = windowStatePath()
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    // 0600: where a person's window sat is not a secret, but the settings directory is private as a
    // rule, and a second policy for one file is how a private directory grows a readable corner.
    writeFileSync(temporary, JSON.stringify(serializeWindowStates(states)), { mode: 0o600 })
    renameSync(temporary, file)
  } catch {
    // A failed window-state write must not stop the app from closing.
  }
}

function readSession(): SessionFile {
  try {
    const file = sessionPath()
    if (!existsSync(file)) return parseSessionWindows(null)
    // The parser owns every version this build has written: bare url strings, then tabs with ownership,
    // then pinned flags and user groups, and now a list of windows. A cast here would make an old file a
    // runtime shape error.
    return parseSessionWindows(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return parseSessionWindows(null)
  }
}

/** Write every regular window's snapshot. Private and Little windows never have one in the map. */
function writeSession(state: SessionFile): void {
  try {
    const file = sessionPath()
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    const contents = JSON.stringify(serializeSessionWindows(state))
    writeFileSync(temporary, contents, { mode: 0o600 })
    renameSync(temporary, file)
  } catch {
    // A failed session write should not prevent shutdown.
  }
}

/**
 * What engine this is, written once at startup.
 *
 * Added because "which runtime is this build running" was asked twice and answered both times by comparing
 * binary sizes - which is a guess dressed as a measurement. A build that generates Chrome's identity in C++
 * reports a vendor string here; the stock one does not.
 */
function writeRuntimeRecord(): void {
  try {
    const file = join(app.getPath('userData'), 'runtime.json')
    const record = {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      vendor: process.versions.kaze === undefined ? null : 'kaze:' + process.versions.kaze,
      at: new Date().toISOString()
    }
    writeFileSync(file, JSON.stringify(record, null, 2))
  } catch {
    // A diagnostic that fails must not stop the app from opening.
  }
}

function sessionPath(): string {
  return join(app.getPath('userData'), 'session.json')
}

/**
 * The catch-all for an `aster://` address nothing recognised.
 *
 * It used to draw the new-tab marketing page, which made a typo look like a working address: the page
 * said "Ask, browse, act" and offered a search box while the address bar showed `aster://typo`. An
 * unknown internal address says so, and offers the two places a person is likely to have meant.
 */
function unknownInternalPage(url: URL): string {
  const lang = pageLanguage()
  const { htmlLang, unknown: copy } = pageCopy(lang)
  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(copy.title)}</title>
<style>
${pageTokens(pageFontScale())}
  * { box-sizing: border-box; }
  body {
    min-height: 100vh; margin: 0; display: grid; place-items: center;
    font-family: "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
    color: var(--ink); background: var(--backboard);
  }
  main { width: min(680px, calc(100vw - 64px)); text-align: center; }
  mark { font-size: calc(12px * var(--font-scale)); font-weight: 700; letter-spacing: .18em; text-transform: uppercase; color: var(--ink-faint); }
  h1 { margin: 14px 0 20px; font-size: calc(22px * var(--font-scale)); line-height: 1.2; letter-spacing: -.02em; font-weight: 700; }
  .target { margin: 0 0 22px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px;
            background: var(--surface); color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); overflow-wrap: anywhere; }
  .actions { display: flex; justify-content: center; gap: 10px; margin: 0; }
  .actions a { display: inline-flex; align-items: center; height: 34px; padding: 0 14px; border: 1px solid var(--border);
               border-radius: var(--radius-md); color: var(--ink); background: var(--surface); font-size: calc(13px * var(--font-scale)); text-decoration: none; }
  .actions a:hover { border-color: var(--accent); color: var(--accent); }
</style>
</head>
<body>
<main>
  <mark>Aster</mark>
  <h1>${escapeHtml(copy.heading)}</h1>
  <p class="target"><code>${escapeHtml(url.href)}</code></p>
  <p class="actions">
    <a href="aster://newtab">${escapeHtml(copy.newTab)}</a>
    <a href="aster://history">${escapeHtml(copy.history)}</a>
  </p>
</main>
</body>
</html>`
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * The palette block the inline pages share.
 *
 * Every generated page prefixes this table - the history page joined in S1, the unknown-address page in
 * S2b - so a page carrying its own `:root` is the drift `inline-theme-parity` reports. The one
 * declaration here that is not a colour is `--font-scale`: the pages are separate documents and cannot
 * see the renderer's value, so `pageTokens(scale)` substitutes this line at render time.
 */
const PAGE_TOKENS = `
  :root {
    color-scheme: light;
    --backboard: #f5f5f5;
    --surface: #ffffff;
    --surface-secondary: #f4f4f4;
    --surface-raised: #ffffff;
    --border: #d6d6d6;
    --border-strong: #c5c5c5;
    --separator: #e0e0e0;
    --ink: #1a1a1a;
    --ink-muted: #4a4a4a;
    --ink-faint: #565656;
    --accent: #0d6ac4;
    --accent-ink: #ffffff;
    --accent-wash: #0d6ac41a;
    --danger: #d32f3f;
    --danger-text: #a82537;
    --danger-line: #d32f3f45;
    --danger-surface: #fdecee;
    --wash: #00000008;
    --hover: #00000012;
    --control-rest: #00000014;
    --control-hover: #0000001f;
    /* Generated pages are separate documents: the renderer's --font-scale cannot reach them, so the
       page's type scale is multiplied by this local 1. Its absence made every reader font-size invalid. */
    --font-scale: 1;
    --radius-sm: 4px;
    --radius-md: 8px;
    --radius-lg: 12px;
    /* Motion: the same five tiers and two curves as the shell, because these pages cannot load the
       shell's stylesheet. tests/motion.test.ts keeps the copy equal to MOTION_MS. */
    --motion-instant: 80ms;
    --motion-fast:    120ms;
    --motion-hover:   150ms;
    --motion-base:    180ms;
    --motion-slow:    260ms;
    --motion-off:     1ms;
    --motion-ease:    cubic-bezier(0.2, 0.8, 0.2, 1);
    --motion-ease-in: cubic-bezier(0.4, 0, 1, 1);
  }

  /* Dark follows the app: main sets nativeTheme.themeSource from the appearance setting, so a page
     that asks prefers-color-scheme gets the theme the user picked, not the one Windows happens to
     be in. Values are the same as [data-theme='dark'] in the renderer's stylesheet. */
  @media (prefers-color-scheme: dark) {
    :root {
      color-scheme: dark;
      --backboard: #0d1420;
      --surface: #16202e;
      --surface-secondary: #1b2431;
      --surface-raised: #24303f;
      --border: #33404f;
      --border-strong: #41505f;
      --separator: #2b3646;
      --ink: #ededed;
      --ink-muted: #b4b4b4;
      --ink-faint: #9a9a9a;
      --accent: #4ba3ff;
      --accent-ink: #08131f;
      --accent-wash: #4ba3ff1f;
      --danger: #ff6b7a;
      --danger-text: #ffa8b0;
      --danger-line: #ff6b7a55;
      --danger-surface: #3a1a20;
      --danger-ink: #ffd0d4;
      --wash: #ffffff08;
      --hover: #ffffff14;
      --control-rest: #ffffff14;
      --control-hover: #ffffff1f;
      --radius-sm: 4px;
      --radius-md: 8px;
      --radius-lg: 12px;
    }
  }

  /* The same floor the shell applies: these pages own their own animations, so the query travels
     with them. 1ms keeps transition/animation end events firing. */
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: var(--motion-off) !important;
      animation-iteration-count: 1 !important;
      transition-duration: var(--motion-off) !important;
    }
  }
`

/**
 * The scale a generated page should be rendered at.
 *
 * Read per render: a page is a separate document, so the renderer's `--font-scale` cannot reach it;
 * navigating to the page again after a settings change picks up the new value without a restart.
 */
const pageFontScale = (): number => settings?.getAppearance().fontScale ?? 1

// Runs at import: an anchor that no longer matches must fail the main process, not the first page.
assertFontScaleAnchor(PAGE_TOKENS)
const pageTokens = (scale: number): string => applyFontScale(PAGE_TOKENS, scale)

const esc = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => {
    const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
    return map[char] ?? char
  })

/**
 * The translate page, including the request.
 *
 * The request happens here rather than in the renderer for one reason that matters: the api key
 * lives in this process, and a page that could ask a model anything would be a way around the
 * agent's own tool permissions.
 */
/**
 * One translation request, with the failure turned into a sentence rather than thrown.
 *
 * A provider can answer 200 with an error object, 404 for a model that no longer exists, or not answer
 * at all. All three are the same decision for the caller - try the next model - so they come back in
 * one shape. The body of an HTTP error is included, cut short: a provider's own words ("model not
 * found") are the only actionable part and a failure page that says only "HTTP 404" is not.
 */
const requestTranslation = async (
  provider: ProviderConfig,
  model: string,
  text: string,
  into: TranslateInto,
  noAnswer: string
): Promise<{ translated?: string; error?: string }> => {
  try {
    const response = await net.fetch(translateEndpoint(provider.baseUrl, provider.protocol), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(provider.protocol === 'anthropic-messages'
          ? { 'x-api-key': provider.apiKey, 'anthropic-version': '2023-06-01' }
          : { authorization: `Bearer ${provider.apiKey}` })
      },
      body: JSON.stringify(translateBody(provider.protocol, model, text, into))
    })
    if (!response.ok) return { error: `HTTP ${response.status}: ${(await response.text()).slice(0, 200)}` }
    const translated = translateResult(provider.protocol, await response.json())
    return translated === null ? { error: noAnswer } : { translated }
  } catch (error) {
    return { error: (error as Error).message }
  }
}

/**
 * Translate a batch of page blocks, in order, with the configured model first and the conversation
 * model as the fallback.
 *
 * The answer is a JSON array; a short array is a partial answer and its missing slots stay `null`
 * (those blocks keep their original text), not an error for the whole batch. Every model failing is
 * the only thrown case, because the caller has a page to leave as it was.
 */
async function translateBlockTexts(
  texts: readonly string[],
  into: TranslateInto
): Promise<readonly (string | null)[]> {
  const provider = settings?.get().provider
  const copy = pageCopy(pageLanguage()).translate
  if (!providerTransportReady(provider)) throw new Error(copy.noProvider)
  const models = translationModels(settings?.getAgentModels()?.translate, provider.model)
  if (models.length === 0) throw new Error(copy.noProvider)
  let lastError = copy.failed
  for (const model of models) {
    const outcome = await requestTranslation(provider, model, pageTranslatePrompt(texts, into), into, copy.noAnswer)
    if (outcome.translated === undefined) {
      lastError = outcome.error ?? copy.failed
      continue
    }
    const parsed = parseBatchAnswer(outcome.translated, texts.length)
    if (parsed.ok) return parsed.texts
    lastError = copy.noAnswer
  }
  throw new Error(lastError)
}

/** In-page translation's model side and site rules, read through the settings store on every call. */
const pageTranslateHost: PageTranslateHost = {
  ready: () => {
    const provider = settings?.get().provider
    return (
      providerTransportReady(provider) &&
      translationModels(settings?.getAgentModels()?.translate, provider.model).length > 0
    )
  },
  target: () => translateIntoFor(pageLanguage()),
  translate: (texts, into) => translateBlockTexts(texts, into),
  sites: () => settings?.getTranslateSites() ?? { auto: [], never: [] },
  setSites: (patch) => settings?.setTranslateSites(patch) ?? { auto: [], never: [] },
  language: () => pageLanguage()
}

async function translatePage(url: URL): Promise<string> {
  const lang = pageLanguage()
  const copy = pageCopy(lang).translate
  const into = translateIntoFor(lang)
  const style = pageTokens(pageFontScale()) + TRANSLATE_CSS
  const text = url.searchParams.get('text') ?? ''
  const state = url.searchParams.get('state') ?? ''
  const retryHref = `aster://translate?state=pending&text=${encodeURIComponent(text)}`

  const problem =
    state === 'empty'
      ? url.searchParams.get('reason') ?? copy.empty
      : selectionProblem(text, undefined, { empty: copy.selectText, tooLong: copy.tooLong })
  if (problem !== null) {
    return renderTranslatePage({
      state: 'error',
      reason: problem,
      escape: esc,
      style,
      lang,
      // Retrying an empty selection cannot produce a different answer; retrying a too-long one would
      // send the same text. The link appears only when there is something that can change.
      ...(text.trim() === '' ? {} : { retryHref })
    })
  }

  // Asking a model to translate Chinese into Chinese spends a request to be told nothing. This is the
  // one skip the app can decide without guessing (see `alreadyInTarget`), and it is said out loud.
  if (alreadyInTarget(text, into)) {
    return renderTranslatePage({
      state: 'done',
      translated: text.trim(),
      note: copy.already,
      escape: esc,
      style,
      lang
    })
  }

  const provider = settings?.get().provider
  const models = providerTransportReady(provider)
    ? translationModels(settings?.getAgentModels()?.translate, provider.model)
    : []
  if (!providerTransportReady(provider) || models.length === 0) {
    return renderTranslatePage({ state: 'error', reason: copy.noProvider, retryHref, escape: esc, style, lang })
  }

  let lastError = copy.failed
  for (const [attempt, model] of models.entries()) {
    const outcome = await requestTranslation(provider, model, text, into, copy.noAnswer)
    if (outcome.translated !== undefined) {
      return renderTranslatePage({
        state: 'done',
        translated: outcome.translated,
        original: text,
        ...(attempt === 0 ? {} : { note: copy.fallback }),
        escape: esc,
        style,
        lang
      })
    }
    lastError = outcome.error ?? copy.failed
  }

  return renderTranslatePage({ state: 'error', reason: lastError, retryHref, escape: esc, style, lang })
}

/**
 * "Find in what you've seen", as a page.
 *
 * History answers immediately; the model may add words, never delay the answer past a few seconds. The
 * wait is bounded here rather than in the page because a `WebContentsView` has no renderer of its own
 * for this document: the response is already the page. On timeout or any failure the local matches are
 * drawn with a note saying the model did not answer - a blank page would look like "you have seen
 * nothing", which is a different and false statement.
 */
async function recallPage(url: URL): Promise<string> {
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 200)
  const historyStore = currentStores().history
  const base = query === '' ? [] : historyStore.suggest({ query, limit: 30 })
  const widenedVisits: RankedVisit[] = []
  let widened = false

  const provider = settings?.get().provider
  if (query !== '' && providerConfigured(provider)) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), RECALL_TIMEOUT_MS)
    try {
      const response = await net.fetch(translateEndpoint(provider.baseUrl, provider.protocol), {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          ...(provider.protocol === 'anthropic-messages'
            ? { 'x-api-key': provider.apiKey, 'anthropic-version': '2023-06-01' }
            : { authorization: `Bearer ${provider.apiKey}` })
        },
        body: JSON.stringify(recallBody(provider.protocol, provider.model, query))
      })
      const answer = response.ok ? translateResult(provider.protocol, await response.json()) : null
      const terms = recallTerms(answer ?? '').filter((term) => term.toLowerCase() !== query.toLowerCase())
      for (const term of terms) {
        for (const visit of historyStore.suggest({ query: term, limit: 20 })) widenedVisits.push(visit)
        if (widenedVisits.length > 0) widened = true
      }
    } catch {
      // Timeout or network trouble: the page is still drawn from what history alone found.
    } finally {
      clearTimeout(timer)
    }
  }

  const seen = new Set<string>()
  const visits: RankedVisit[] = []
  for (const visit of [...base, ...widenedVisits]) {
    if (seen.has(visit.url)) continue
    seen.add(visit.url)
    visits.push(visit)
    if (visits.length >= 30) break
  }
  return renderRecallPage({
    query,
    visits,
    widened,
    escape: esc,
    style: pageTokens(pageFontScale()) + RECALL_CSS,
    lang: pageLanguage()
  })
}
/**
 * The rows both history surfaces draw: the live store plus the imported file, deduplicated for display.
 *
 * Deliberately separate from `HistoryStore.suggest()`: the address bar ranks raw visits by frequency, and the
 * display merge collapses each url to its newest visit. Feeding this list to the ranker would turn every url's
 * count into 1 - which is why `mergeForHistoryList` returns a wrapper with `forDisplayOnly`, and why this
 * function is only called from the list paths, never from the suggest handler.
 */
function historyListRows(
  options: { query?: string; limit?: number } = {},
  profileId: string = activeProfileId()
): {
  rows: HistoryListRow[]
  total: number
  problems: readonly string[]
} {
  const stores = storesFor(profileId)
  // A profile's imported history is its own file, next to its history store: one account's imported
  // pages are not another's. Default's is the path every pre-profile import wrote.
  const imported = loadImportedHistory(profileFile(profileId, 'history-imported.jsonl'))
  const own =
    stores.history.list(options.query === undefined ? { limit: 1_000 } : { query: options.query, limit: 1_000 })
  return {
    rows: mergeHistoryRows(own, imported.records, options),
    total: stores.history.count() + imported.records.length,
    problems: imported.problems
  }
}

function historyPage(url: URL): string {
  const lang = pageLanguage()
  const { htmlLang, locale, history: copy } = pageCopy(lang)
  const profileId = activeProfileId()
  const historyStore = storesFor(profileId).history
  const query = url.searchParams.get('q') ?? ''
  const action = url.searchParams.get('action')
  let notice = ''
  let pendingDelete: { id: string; title: string } | undefined
  if (action === 'delete') {
    const id = url.searchParams.get('id') ?? ''
    if (url.searchParams.get('confirm') === 'yes') {
      notice = historyStore.delete(id) ? copy.deleted : copy.notFound
    } else {
      // One press asks, the second one removes: a visit is the only record that this page was ever
      // read, and the row is a single link away from a mis-click.
      const target = historyStore.list({ limit: 1_000 }).find((visit) => visit.id === id)
      if (target === undefined) notice = copy.notFound
      else pendingDelete = { id: target.id, title: target.title || target.url }
    }
  } else if (action === 'clear' && url.searchParams.get('confirm') === 'yes') {
    historyStore.clear()
    notice = copy.cleared
  }

  const display = historyListRows({ query, limit: 500 }, profileId)
  const visits = display.rows
  const total = display.total
  if (notice === '' && display.problems.length > 0) notice = display.problems[0] ?? ''
  const showClearConfirm = action === 'clear'
  const groups = new Map<string, typeof visits>()
  const dayFormat = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })
  const timeFormat = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
  for (const visit of visits) {
    const key = dayFormat.format(new Date(visit.visitedAt))
    const group = groups.get(key) ?? []
    group.push(visit)
    groups.set(key, group)
  }

  const preservedQuery = query ? `&q=${encodeURIComponent(query)}` : ''
  const groupHtml = [...groups.entries()].map(([label, groupVisits]) => `
    <section>
      <h2>${escapeHtml(label)}</h2>
      <div class="items">
        ${groupVisits.map((visit) => {
          const icon = favicons?.urlFor(visit.url) ?? null
          return `
          <article>
            <a class="visit" href="${escapeHtml(visit.url)}">
              ${icon === null
                ? '<span class="favicon empty" aria-hidden="true"></span>'
                : `<img class="favicon" alt="" src="${escapeHtml(icon)}">`}
              <strong>${escapeHtml(visit.title || visit.url)}</strong>
              <span>${escapeHtml(visit.url)}</span>
            </a>
            <div class="visit-side">
              <time>${escapeHtml(timeFormat.format(new Date(visit.visitedAt)))}</time>
              ${visit.id === null
                ? `<span class="count">${escapeHtml(copy.imported)}</span>`
                : `<a class="remove" href="aster://history?action=delete&id=${encodeURIComponent(visit.id)}${preservedQuery}">${escapeHtml(copy.remove)}</a>`}
            </div>
          </article>
        `}).join('')}
      </div>
    </section>
  `).join('')

  const summary = historySummary(copy, notice, total, visits.length, escapeHtml)

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(copy.title)}</title>
<style>
${pageTokens(pageFontScale())}
  * { box-sizing: border-box; }
  body {
    min-height: 100vh; margin: 0; color: var(--ink); background: var(--backboard);
    font-family: "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
  }
  header, main { width: min(900px, calc(100% - 52px)); margin: auto; }
  header { padding: 32px 0 16px; }
  h1 { margin: 0 0 18px; font-size: calc(32px * var(--font-scale)); line-height: 1.15; letter-spacing: -.02em; font-weight: 600; }
  .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  form.search { flex: 1; min-width: 220px; display: flex; height: 36px; overflow: hidden; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
  form.search input { flex: 1; min-width: 0; border: 0; padding: 0 12px; outline: 0; color: inherit; background: transparent; font: inherit; font-size: calc(13px * var(--font-scale)); }
  form.search button { border: 0; padding: 0 14px; background: var(--accent); color: var(--accent-ink); font-size: calc(13px * var(--font-scale)); font-weight: 600; cursor: pointer; }
  .danger, .quiet { height: 36px; padding: 0 12px; display: inline-flex; align-items: center; border-radius: var(--radius-md); font-size: calc(12px * var(--font-scale)); text-decoration: none;
                    transition: color var(--motion-hover) var(--motion-ease), border-color var(--motion-hover) var(--motion-ease); }
  .danger { border: 1px solid var(--danger); color: var(--danger-text); background: var(--danger-surface); }
  .danger:hover { border-color: var(--danger-text); }
  .quiet { border: 1px solid var(--border); color: var(--ink-muted); background: var(--surface); }
  .quiet:hover { color: var(--ink); }
  .notice { margin: 10px 0 0; color: var(--ink-muted); font-size: calc(12px * var(--font-scale)); }
  .confirm { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; width: min(900px, calc(100% - 52px));
             margin: 12px auto 0; padding: 10px 12px; border: 1px solid var(--danger); border-radius: 8px;
             background: var(--danger-surface); color: var(--danger-text); font-size: calc(13px * var(--font-scale)); }
  .confirm a { padding: 2px 8px; border-radius: var(--radius-md); text-decoration: none; font-size: calc(12px * var(--font-scale)); }
  .confirm a:hover { background: var(--surface-secondary); }
  main { padding-bottom: 34px; }
  section { margin-top: 18px; }
  h2 { margin: 0 0 8px; font-size: calc(13px * var(--font-scale)); color: var(--ink-muted); font-weight: 600; }
  .items { display: flex; flex-direction: column; gap: 8px; }
  article {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px;
    padding: 12px 16px; border-radius: var(--radius-md); background: var(--surface);
  }
  .visit { min-width: 0; display: grid; grid-template-columns: 16px minmax(0, 1fr); column-gap: 8px; align-items: center; color: inherit; text-decoration: none; }
  .visit .favicon { grid-row: 1 / span 2; width: 16px; height: 16px; border-radius: var(--radius-sm); }
  .visit .favicon.empty { background: var(--surface-secondary); }
  .visit strong { grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(13px * var(--font-scale)); font-weight: 600;
                  transition: color var(--motion-hover) var(--motion-ease); }
  .visit span { grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .visit:hover strong { color: var(--accent); }
  .visit-side { display: flex; align-items: center; gap: 8px; }
  time { color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  .remove { color: var(--ink-muted); font-size: calc(12px * var(--font-scale)); text-decoration: none; padding: 4px 8px; border-radius: var(--radius-md);
            transition: color var(--motion-hover) var(--motion-ease), background-color var(--motion-hover) var(--motion-ease); }
  .remove:hover { color: var(--danger-text); background: var(--danger-surface); }
  .empty { margin-top: 32px; padding: 32px; text-align: center; border-radius: var(--radius-lg); color: var(--ink-faint); font-size: calc(16px * var(--font-scale)); }
  .count { color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); }
  @media (max-width: 620px) { article { grid-template-columns: 1fr; } .visit-side { justify-content: space-between; } }
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: var(--motion-off) !important;
      animation-iteration-count: 1 !important;
      transition-duration: var(--motion-off) !important;
    }
  }
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(copy.title)}</h1>
  <div class="row">
    <form action="aster://history" class="search" method="GET">
      <input autocomplete="off" name="q" placeholder="${escapeHtml(copy.searchPlaceholder)}" value="${escapeHtml(query)}">
      <button type="submit">${escapeHtml(copy.search)}</button>
    </form>
    ${showClearConfirm
      ? `<a class="danger" href="aster://history?action=clear&confirm=yes${preservedQuery}">${escapeHtml(copy.confirmClear)}</a>`
      : `<a class="danger" href="aster://history?action=clear${preservedQuery}">${escapeHtml(copy.clear)}</a>`}
    <a class="quiet" href="aster://newtab">${escapeHtml(copy.newTab)}</a>
  </div>
  <p class="notice">${summary}</p>
</header>
${pendingDelete === undefined ? '' : `<div class="confirm" role="alert">
  <span>${escapeHtml(fill(copy.removeQuestion, { title: pendingDelete.title }))}</span>
  <a class="danger" href="aster://history?action=delete&id=${encodeURIComponent(pendingDelete.id)}&confirm=yes${preservedQuery}">${escapeHtml(copy.confirmRemove)}</a>
  <a class="quiet" href="aster://history?q=${encodeURIComponent(query)}">${escapeHtml(copy.cancel)}</a>
</div>`}
<main>
  ${visits.length === 0
    ? `<div class="empty">${escapeHtml(copy.empty)}</div>`
    : groupHtml}
</main>
</body>
</html>`
}

/**
 * The activity recorder's event path, shared by every regular window.
 *
 * Private and Little managers have `traceSink: null`; this function is never reached from them. Tab
 * ids are process-wide, so one recorder can hold all regular windows without a window key.
 */
function recordActivityTrace(event: ActivityTraceEvent): void {
  if (event.kind === 'opened') {
    activityRuntime?.opened({
      id: event.tabId,
      url: event.url,
      title: event.title,
      private: event.private,
      agent: event.agent
    })
  } else if (event.kind === 'title') {
    activityRuntime?.title(event.tabId, event.title)
  } else if (event.kind === 'dom-ready') {
    activityRuntime?.domReady(event.tabId)
  } else if (event.kind === 'navigate') {
    activityRuntime?.navigation({
      tabId: event.tabId,
      url: event.url,
      isSameDocument: event.isSameDocument,
      rendererInitiated: false,
      index: event.index,
      length: event.length
    })
  } else {
    activityRuntime?.closed(event.tabId)
  }
}

async function bootstrap(): Promise<void> {
  settings = new SettingsStore()
  zoomStore = new ZoomStore()
  toolbarStore = new ToolbarStore()
  // Read once, before a window exists: a user's key has to be in place for the first keystroke, not
  // the second launch. A hand-edited file that cannot be parsed falls back to the table's own keys.
  try {
    keyOverrides = sanitizeOverrides(
      JSON.parse(readFileSync(join(app.getPath('userData'), 'keybindings.json'), 'utf8'))
    ).overrides
  } catch {
    keyOverrides = {}
  }
  bookmarks = new BookmarkStore(join(app.getPath('userData'), 'bookmarks.json'))
  const downloadStore = new DownloadStore(join(app.getPath('userData'), 'downloads.json'))
  downloads = downloadStore
  const mediaGrants = new MediaGrantStore(join(app.getPath('userData'), 'media-grants.json'))
  const mediaTools = new MediaTools({
    dir: join(app.getPath('userData'), 'media-tools'),
    // Chromium's network stack: the system proxy settings apply to tool downloads too.
    fetch: (url, init) => net.fetch(url, init)
  })
  mediaManager = new MediaManager({
    downloads: downloadStore,
    downloadsFolder: () => app.getPath('downloads'),
    tools: mediaTools,
    grants: mediaGrants,
    addRequestHeaders: addOneShotHeaders,
    // The card belongs to a window; the router picks the one holding the tab, or the one in front.
    confirm: (request) => {
      const router = browserRouter
      if (router === null) return Promise.reject(new Error('No window is open to ask in.'))
      return router.confirmAction(request)
    },
    startFileDownload: (session, url) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      pendingDownloadId = id
      try {
        session.downloadURL(url)
      } catch (error) {
        pendingDownloadId = null
        throw error
      }
      return id
    },
    notify: (event) => broadcast(event),
    execPath: process.execPath
  })
  profiles = new ProfileStore(join(app.getPath('userData'), 'profiles.json'))
  // Before any profile session is opened: a deleted profile's partition cannot be released while its
  // Chromium databases are held, so the next launch finishes the job.
  sweepRemovedProfileFiles()
  // The spaces store is told which profiles exist: a hand-edited file naming a deleted one must land its
  // spaces in Default rather than point at a profile that will never load.
  spaces = new SpacesStore(join(app.getPath('userData'), 'spaces.json'), (id) => profiles?.has(id) === true)
  scheduled = new ScheduledStore(join(app.getPath('userData'), 'scheduled.json'))
  // Constructing the store opens nothing: the 138 ms first-run migration is not on this path by design.
  activity = new ActivityStore({
    database: join(app.getPath('userData'), 'activity.db'),
    legacy: join(app.getPath('userData'), 'activity.jsonl')
  })

  // The selection result cards: their state lives in its own module, this only hands it the two
  // things it cannot know - how to run a background turn, and which language to draw in.
  selectionCards = new SelectionCards({
    turn: (request) => {
      if (agent === null) return Promise.reject(new Error('The agent is not running.'))
      return agent.selectionTurn(request)
    },
    language: pageLanguage
  })

/**
 * Says each selection-bar refusal exactly once per process.
 *
 * A bar that never appears looks the same whether the message was dropped or nothing was selected, so a
 * refusal has to be visible. It is not a per-event log: the same reason repeating every mousemove would be
 * noise, and noise is what makes a real line invisible.
 */
const selectionRefusals = (() => {
  const seen = new Set<string>()
  return {
    note: (reason: string): void => {
      if (seen.has(reason)) return
      seen.add(reason)
      console.warn(`[selection] bar request ignored: ${reason}`)
    }
  }
})()

/**
 * One file out of the built renderer, for a document the aster:// handler serves.
 *
 * The guard is the whole point: the path comes from a url, and `join` would happily walk up out of the
 * directory, so the resolved path has to still be inside it. A missing file is a 404 and not a fallback -
 * a page that quietly gets the wrong script looks like a rendering bug for an hour.
 */
function serveBuiltFile(root: string, pathname: string): Response {
  const resolvedRoot = resolve(root)
  const resolved = resolve(resolvedRoot, `.${pathname}`)
  if (!resolved.startsWith(resolvedRoot + sep) || !existsSync(resolved)) {
    return new Response('not found', { status: 404 })
  }
  const types: Record<string, string> = {
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.png': 'image/png'
  }
  const ext = extname(resolved).toLowerCase()
  return new Response(readFileSync(resolved), {
    headers: {
      'content-type': types[ext] ?? 'application/octet-stream',
      // Hashed filenames: safe to cache, and caching is what keeps a new tab from re-downloading the bundle.
      'cache-control': 'public, max-age=31536000, immutable'
    }
  })
}

/**
 * What the new-tab page is allowed to know.
 *
 * `frequent` is counted here rather than in the page: the page gets one array and draws it. `closed` comes
 * from the manager's stack, which is filled at the only moment the url is still known - the close itself -
 * and lives in memory for one run on purpose: a persisted list would keep offering pages from last week.
 * Either list can be empty, and an empty list makes the model drop that block, which is the rule that a
 * block with nothing in it is not drawn.
 */
function newtabBlob(): { closed: unknown[]; frequent: Array<{ url: string; title: string; visitCount: number }>; language: string; fontScale: number } {
  const counts = new Map<string, { url: string; title: string; visitCount: number }>()
  const profileId = activeProfileId()
  for (const visit of storesFor(profileId).history.list({ limit: 500 })) {
    const seen = counts.get(visit.url)
    if (seen === undefined) counts.set(visit.url, { url: visit.url, title: visit.title || visit.url, visitCount: 1 })
    else seen.visitCount += 1
  }
  const frequent = [...counts.values()].sort((a, b) => b.visitCount - a.visitCount).slice(0, 8)
  // Private closes are left out, and so is another profile's: the new-tab page is shared with anyone
  // looking at this profile's window, and a url from a different one would leak that it was visited.
  return {
    closed: windows
      .regular()
      .flatMap((entry) => entry.value.browser.closedStackSnapshot())
      .filter((entry) => !entry.private && entry.profileId === profileId),
    frequent,
    language: settings?.getLanguage() ?? 'system',
    // The new-tab page loads the shell's stylesheet, whose fallback is 1. The page cannot read settings
    // itself (no preload), so the value travels with the blob it already fetches.
    fontScale: pageFontScale()
  }
}

  // The selection bar, page half arrives here (see src/preload/page-selection.ts for the page end).
  //
  // Two rules are enforced here rather than in the page: the placement is computed by the shared model from
  // the viewport main knows, and the tab is found from the sender rather than from the payload. A page can
  // put any tab id it likes in a message; it cannot choose which webContents sent it.
  ipcMain.on(SELECTION_EVENT_CHANNEL, (event, payload: unknown) => {
    const refuse = (reason: string): void => {
      selectionRefusals.note(reason)
      if (!event.sender.isDestroyed()) event.sender.send(SELECTION_PLACE_CHANNEL, { kind: 'ignored', reason })
    }
    const manager = managerOfContents(event.sender.id)
    const tabId = manager?.tabIdOfWebContents(event.sender.id) ?? null
    if (tabId === null) return refuse(manager === null ? 'browser-not-ready' : 'tab-not-found')
    const message = selectionEventOf(payload)
    if (message === null) return refuse('payload-rejected')
    const pageHost = (() => {
      try {
        return new URL(manager?.webContentsOf(tabId)?.getURL() ?? '').hostname.replace(/^www\./, '')
      } catch {
        return ''
      }
    })()
    if (message.kind === "action") {
      if (message.action === 'hide-site') {
        if (pageHost !== '') {
          settings?.hideSelectionSite(pageHost)
          broadcast({ type: 'settings', settings: settings?.publicPath() })
        }
        if (!event.sender.isDestroyed()) event.sender.send(SELECTION_PLACE_CHANNEL, { kind: "clear" })
        return
      }
      if (message.action === 'explain' || message.action === 'ask' || message.action === 'rewrite') {
        // A password field has no bar in the first place; this repeats the rule at the boundary for
        // the same reason the text rules do - a page can post an action itself.
        const target = message.target ?? null
        if (target?.password === true) return refuse('password-target')
        if (manager === null || manager === undefined || selectionCards === null) return refuse('cards-not-ready')
        selectionCards.begin({
          manager,
          tabId,
          kind: message.action,
          text: message.text,
          rect: message.rect ?? { x: 0, y: 0, width: 1, height: 1 },
          target
        })
        return
      }
      manager?.selectionAction(tabId, message.action, message.text)
      return
    }
    if (message.kind === "clear") {
      event.sender.send(SELECTION_PLACE_CHANNEL, { kind: "clear" })
      return
    }
    // A site where the eye button was used has no bar, before any geometry is computed.
    if (pageHost !== '' && settings?.getSkillsSettings().hiddenSelectionSites.includes(pageHost)) {
      event.sender.send(SELECTION_PLACE_CHANNEL, { kind: "clear" })
      return
    }
    const viewport = manager?.viewportOf(tabId) ?? null
    if (viewport === null) return refuse('tab-went-away')
    const copy = selectionCopy(pageLanguage())
    const target = message.target ?? null
    const canWrite = writeRefusal(target) === null
    const actions = [
      { id: 'copy', label: copy.actions.copy, text: message.text },
      { id: 'translate', label: copy.actions.translate, title: copy.actions.translateTitle, text: message.text },
      { id: 'explain', label: copy.actions.explain, title: copy.actions.explainTitle, text: message.text },
      { id: 'ask', label: copy.actions.ask, title: copy.actions.askTitle, text: message.text },
      ...(canWrite
        ? [{ id: 'rewrite', label: copy.actions.rewrite, title: copy.actions.rewriteTitle, text: message.text }]
        : []),
      { id: 'hide-site', label: copy.actions.hideSite, title: copy.actions.hideSiteTitle }
    ]
    const placement = placeSelectionBar(
      message.rect,
      viewport,
      selectionBarSize(
        actions.map((action) => action.label),
        Math.max(1, viewport.width - 2 * 8)
      )
    )
    event.sender.send(SELECTION_PLACE_CHANNEL, {
      kind: "place",
      x: placement.left,
      y: placement.top,
      actions
    })
  })

  serveInternalRequest = async (request: Request) => {
    const url = new URL(request.url)
    if (url.hostname === 'selection-card') {
      return selectionCards?.page(url) ?? new Response(null, { status: 404 })
    }
    if (url.hostname === 'quick-look') {
      // The card's controls are two links to this address. A link is answered where the state lives -
      // the same shape the history page uses for its delete rows - so the controls page needs no
      // bridge at all. The action runs after the answer, because closing the card destroys the very
      // view that is waiting for this response.
      const action = url.pathname.replace(/^\//, '')
      if (action === 'close' || action === 'promote') {
        setTimeout(() => {
          for (const entry of windows.all()) entry.value.browser.quickLookAction(action)
        }, 0)
      }
      return new Response(renderQuickLookControls(pageLanguage()), {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store'
        }
      })
    }
    if (url.hostname === 'error' || url.pathname === '/error') {
      // The failed address arrives as a query parameter, not as the page's own url: the page has to
      // survive long enough to show the address, and a navigation that keeps failing cannot.
      const failed = url.searchParams.get('url') ?? ''
      const rawCode = Number(url.searchParams.get('code') ?? '')
      const html = renderErrorPage({
        url: failed,
        code: Number.isFinite(rawCode) ? rawCode : 0,
        description: url.searchParams.get('desc') ?? '',
        escape: escapeHtml,
        lang: pageLanguage(),
        style: pageTokens(pageFontScale()) + ERROR_CSS
      })
      return new Response(html, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store'
        }
      })
    }
    if (url.hostname === 'history' || url.pathname === '/history') {
      return new Response(historyPage(url), {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store'
        }
      })
    }
    if (url.hostname === 'bookmarks' || url.pathname === '/bookmarks') {
      // Read at request time, not at startup: the page is generated on every visit, so a bookmark
      // added in another tab is already there when this one is opened.
      // The page writes `?action=remove&url=...` links, so the route has to read both halves.
      // A link nobody reads is a button that does nothing, and it looks exactly like a working
      // one until the day someone presses it.
      const action = url.searchParams.get('action')
      const profileId = activeProfileId()
      const bookmarkStore = storesFor(profileId).bookmarks
      let notice = url.searchParams.get('notice') ?? ''
      if (action === 'remove' && url.searchParams.get('confirm') === 'yes') {
        const target = url.searchParams.get('url') ?? ''
        const rows = bookmarkStore.list()
        const index = rows.findIndex((entry) => entry.url === target)
        const existing = index >= 0 ? rows[index] : undefined
        const removed = mutateBookmarks(profileId, (store) => store.remove(target))
        notice = removed ? pageCopy(pageLanguage()).bookmarks.noticeRemoved : pageCopy(pageLanguage()).bookmarks.noticeNotFound
        // The page cannot show an undo: it is a generated document with no bridge. Main tells the
        // shell, which owns the one toast slot and restores the row when it is pressed - with the time
        // and list position it had, because an undo is not a new save.
        if (removed && existing !== undefined) {
          broadcast({
            type: 'ux',
            notice: {
              kind: 'bookmark-removed',
              url: existing.url,
              title: existing.title,
              addedAt: existing.addedAt,
              index
            }
          })
        }
      }
      const query = url.searchParams.get('q') ?? ''
      const html = renderBookmarksPage({
        bookmarks: bookmarkStore.query(query),
        notice,
        query,
        escape: (value) =>
          value.replace(/[&<>"']/g, (char) => {
            const map: Record<string, string> = {
              '&': '&amp;',
              '<': '&lt;',
              '>': '&gt;',
              '"': '&quot;',
              "'": '&#39;'
            }
            return map[char] ?? char
          }),
        style: pageTokens(pageFontScale()) + BOOKMARKS_CSS,
        lang: pageLanguage(),
        iconFor: (url) => favicons?.urlFor(url) ?? null
      })
      return new Response(html, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store'
        }
      })
    }
    if (url.hostname === 'reader' || url.pathname === '/reader') {
      const id = Number(url.searchParams.get('id') ?? '')
      const article = Number.isFinite(id)
        ? windows.all().map((entry) => entry.value.browser.readerArticle(id)).find((value) => value !== undefined)
        : undefined
      const reason = url.searchParams.get('reason')
      const html =
        article === undefined
          ? renderReaderNotice(
              reason ?? '这篇文章的内容已经被回收了：重新打开一次阅读模式即可。',
              pageTokens(pageFontScale()) + READER_CSS
            )
          : renderReaderPage(article, pageTokens(pageFontScale()) + READER_CSS)
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
    }
    if (url.hostname === 'translate' || url.pathname === '/translate') {
      // Only a selection lands on this page now. Whole-page translation rewrites the page in place,
      // so there is no extracted article to render here and no `?page=` key to look up.
      const html = await translatePage(url)
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
    }
    if (url.hostname === 'recall' || url.pathname === '/recall') {
      const html = await recallPage(url)
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
    }
    if (url.hostname === 'activity' || url.pathname === '/activity') {
      const lang = pageLanguage()
      const copy = pageCopy(lang).activity
      const requested = url.searchParams.get('view') ?? 'overview'
      const view: ActivityView =
        requested === 'threads' || requested === 'notes' || requested === 'log' ? requested : 'overview'
      let notice = ''
      const action = url.searchParams.get('action') ?? ''
      if (action === 'clear') {
        clearedActivity.keep(activity?.list(MAX_ACTIVITY_ENTRIES) ?? [])
        activity?.clear()
        activityRuntime?.clear()
        notice = copy.noticeCleared
        broadcast({ type: 'ux', notice: { kind: 'activity-cleared', count: clearedActivity.current.length } })
      } else if (action === 'retry') {
        activityRuntime?.retryFailed()
        notice = copy.retryNotice
      } else if (action === 'flush') {
        activityRuntime?.flush()
        notice = copy.summarizeStarted
      } else if (action === 'settings') {
        // Settings is a dialog in the shell, not a document; the page is a WebContentsView and the
        // shell already owns one action channel for exactly this kind of hand-off.
        mainWindow?.webContents.send('aster:action', 'settings:open')
      } else if (action === 'exclude') {
        const site = normalizeSiteInput(url.searchParams.get('site') ?? '')
        if (site !== '') {
          settings?.addActivityExcludedSite(site)
          // Exclusion covers the past too: a row kept after the user excluded the site would still
          // be a record of the visit they asked to forget.
          activity?.forgetSite(site)
          activityRuntime?.forgetSite(site)
          notice = fill(copy.excludedNotice, { site })
        }
      }
      // The filters come from the url, so the page stays a static document: a link is a filter, and
      // reloading the page keeps it. `filterActivity` decides; this only reads the two parameters.
      const kind = url.searchParams.get('kind') ?? ''
      const query = url.searchParams.get('q') ?? ''
      // One read, then both numbers from it: the page says "12 条（全部 480 条）", and two reads taken a
      // moment apart can disagree - the same shape as a count and a list from different instants being
      // reported as one fact. The window is 300 rows because a page nobody scrolls past that is a log.
      const all = activity?.list(1000) ?? []
      const shown = all.slice(0, ACTIVITY_WINDOW)
      const overview = view === 'overview' ? activityRuntime?.overview() : undefined
      const threads = view === 'threads' ? activityRuntime?.threads() : undefined
      const notes = view === 'notes' ? activityRuntime?.notes() : undefined
      const observer = overview?.observer ?? activityRuntime?.observer.status()
      const html = renderActivityPage({
        entries: filterActivity(shown, { kind, query }),
        filter: { kind, query },
        total: all.length,
        window: shown.length,
        notice,
        view,
        overview,
        threads,
        notes,
        observer,
        siteJobs: readSiteJobs(join(app.getPath('userData'), 'skills')),
        escape: (value) =>
          value.replace(/[&<>"']/g, (char) => {
            const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
            return map[char] ?? char
          }),
        style: pageTokens(pageFontScale()) + ACTIVITY_CSS,
        lang
      })
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
    }
    if (url.hostname === 'downloads' || url.pathname === '/downloads') {
      const action = url.searchParams.get('action')
      let notice = ''
      if (action === 'forget') {
        const id = url.searchParams.get('id') ?? ''
        const downloadsCopy = pageCopy(pageLanguage()).downloads
        notice = downloads?.get(id) === undefined ? downloadsCopy.noticeGone : downloadsCopy.noticeForgotten
        if (downloads?.get(id) !== undefined) {
          downloads.update(id, { state: 'interrupted', path: '' })
          const kept = (downloads?.list() ?? []).filter((entry) => entry.id !== id)
          downloads.clear()
          for (const entry of [...kept].reverse()) downloads?.upsert(entry)
        }
      } else if (action === 'clear') {
        clearedDownloads.keep(downloads?.list() ?? [])
        downloads?.clear()
        notice = pageCopy(pageLanguage()).downloads.noticeCleared
        broadcast({ type: 'ux', notice: { kind: 'downloads-cleared', count: clearedDownloads.current.length } })
      } else if (action === 'reveal') {
        const id = url.searchParams.get('id') ?? ''
        const row = downloads?.get(id)
        if (row !== undefined && row.path !== '') {
          shell.showItemInFolder(row.path)
          notice = pageCopy(pageLanguage()).downloads.noticeRevealed
        } else {
          notice = pageCopy(pageLanguage()).downloads.noticeMissing
        }
      } else if (action === 'open') {
        const id = url.searchParams.get('id') ?? ''
        const row = downloads?.get(id)
        if (row !== undefined && row.path !== '') {
          const problem = await shell.openPath(row.path)
          const downloadsCopy = pageCopy(pageLanguage()).downloads
          notice = problem === '' ? downloadsCopy.noticeOpened : fill(downloadsCopy.noticeOpenFailed, { detail: problem })
        } else {
          notice = pageCopy(pageLanguage()).downloads.noticeMissing
        }
      } else if (action === 'cancel') {
        const id = url.searchParams.get('id') ?? ''
        const item = liveDownloads.get(id)
        if (item !== undefined) {
          // Recorded before `cancel()`: the done event can arrive in the same tick, and by then the
          // difference between a user's cancel and a dropped connection is no longer visible.
          cancelledByUser.add(id)
          item.cancel()
          notice = pageCopy(pageLanguage()).downloads.noticeCancelled
        } else if (mediaManager?.cancel(id) === true) {
          downloads?.update(id, { state: 'interrupted' })
          notice = pageCopy(pageLanguage()).downloads.noticeCancelled
        } else {
          notice = pageCopy(pageLanguage()).downloads.noticeEnded
        }
      } else if (action === 'media') {
        const tabId = Number(url.searchParams.get('tab'))
        const itemId = url.searchParams.get('item') ?? ''
        const raw = url.searchParams.get('quality')
        const quality: MediaQuality =
          raw === 'audio' || raw === '1080' || raw === '720' || raw === '480' ? raw : 'best'
        try {
          if (mediaManager === null || !Number.isFinite(tabId)) throw new Error('那个页面已经不在了')
          await mediaManager.downloadItem(tabId, itemId, quality)
          notice = pageCopy(pageLanguage()).downloads.mediaStarted
        } catch (error) {
          notice = fill(pageCopy(pageLanguage()).downloads.mediaFailed, {
            detail: error instanceof Error ? error.message : String(error)
          })
        }
      }
      const html = renderDownloadsPage({
        downloads: downloads?.list() ?? [],
        media: mediaManager?.allItems() ?? [],
        notice,
        escape: (value) =>
          value.replace(/[&<>"']/g, (char) => {
            const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
            return map[char] ?? char
          }),
        style: pageTokens(pageFontScale()) + DOWNLOADS_CSS,
        lang: pageLanguage()
      })
      return new Response(html, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
      })
    }
    // The new-tab page (newtab-route). A built React document, not a generated string: it shares the shell's
    // tokens and components, which a page assembled in the main process cannot do. It gets its data from the
    // element the protocol fills in below, because a sandboxed tab has no preload and therefore no way to ask.
    if (url.hostname === 'newtab' || url.pathname === '/newtab') {
      const rendererRoot = join(__dirname, '../renderer')
      if (url.pathname.startsWith('/assets/')) return serveBuiltFile(rendererRoot, url.pathname)
      const shell = join(rendererRoot, 'newtab.html')
      if (!existsSync(shell)) {
        // Only reachable from a build that did not include the entry. Say so; do not serve the old page and
        // let the next person believe the new one shipped.
        return new Response('new-tab page is missing from this build', { status: 500 })
      }
      const html = readFileSync(shell, 'utf8')
      // `<` escaped so a title containing `</script>` cannot end the element early.
      const data = JSON.stringify(newtabBlob()).replace(/</g, '\\u003c')
      const filled = html.replace(
        /(<script id="newtab-data"[^>]*>)[\s\S]*?(<\/script>)/,
        (_match, open: string, close: string) => open + data + close
      )
      return new Response(filled, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
      })
    }
    return new Response(unknownInternalPage(url), {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    })
  }

  serveIconRequest = async (request: Request) => {
    // The path is the store's file name and nothing else: no directory is assembled from the request,
    // so a crafted `../../` cannot name a file outside the cache. `pathFor` is the same rule as a test.
    const name = decodeURIComponent(new URL(request.url).pathname.replace(/^\//, ''))
    const path = favicons?.pathFor(name) ?? null
    const mime = favicons?.mimeFor(name) ?? null
    if (path === null || mime === null) return new Response(null, { status: 404 })
    try {
      const bytes = await readFile(path)
      return new Response(bytes, {
        headers: {
          'content-type': mime,
          // Content addressing makes this safe: a hash never names different bytes. The file may be
          // evicted later, and a renderer that still holds the address then gets a 404, which is a
          // missing icon rather than a wrong one.
          'cache-control': 'public, max-age=31536000, immutable'
        }
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  }

  installInternalProtocols(electronSession.defaultSession)

  // Before the first window paints a page: a handler installed after a page loads is a page that was
  // already allowed to ask.
  adblock = new AdblockStore(join(app.getPath('userData'), 'adblock.json'))
  subscriptions = new AdblockSubscriptions(join(app.getPath('userData'), 'adblock'))
  // A refresh changes the rules behind the hook; the next request recompiles the index.
  subscriptions.onChange = () => {
    compiledDirty = true
  }
  syncSubscriptions()
  // Where pages live, decided once at startup and never per tab: a tab that switched sessions mid-life
  // would take its cookies with it into a place the shell can reach.
  const layout = planPartitions(settings?.getBehaviour().sessionLayout ?? 'shared')
  webSession = layout.layout === 'split' ? electronSession.fromPartition(layout.web) : electronSession.defaultSession
  webSessionPartition = layout.layout === 'split' ? layout.web : null
  const violations = partitionViolations(layout)
  if (violations.length > 0) {
    // Refused rather than repaired: a plan that violates its own invariants would put page cookies where the
    // shell can read them, which is the whole thing the split is for.
    throw new Error(`会话分层方案不成立：${violations.join('；')}`)
  }
  console.log(`[session] layout=${layout.layout} web=${layout.web}`)
  // One downloads list for every session: the browsing one now, each profile's as it is made.
  installDownloadListener(pageSession())
  // The plan's sessions, not two hardcoded ones. `handlerGaps` in session-partition names what a session
  // needs; installing into a hand-written list is how a new session ends up without its handlers.
  const pageSessions = [pageSession(), privateSessionFor()]
  // Extensions' rules belong to the browsing session only: a private page is not one an extension can
  // see, and its requests are not ones an extension may decide on.
  dnr = new DnrManager(pageSession(), join(app.getPath('userData'), 'dnr'))
  dnr.install()
  pageSessions.forEach((target, index) => {
    // A split layout's page session is a partition; the shared private one is in memory. Neither is
    // the default session, so neither would answer `aster://` without this line.
    installInternalProtocols(target)
    applyBrowserIdentity(target)
    installAdblock(index, target, index === 0 ? dnr : null)
  })
  for (const target of pageSessions) installSitePermissions(target)
  // Only the browsing session is sniffed. The private one is not: a list of what a private page loaded
  // is the page, and it is exactly what private browsing promises not to keep.
  mediaManager?.installSession(pageSession())
  syncThemeSurface()

  // Every regular window the last session had, or one empty window. Managers exist before the stores
  // below because their sinks are closures over the globals; nothing loads a page until `openInitial`
  // runs after `setUpExtensions`.
  const savedWindowStates = readWindowStates()
  const restoredSession = settings.get().restoreSession ? readSession() : parseSessionWindows(null)
  const windowCount = Math.max(1, restoredSession.windows.length)
  const regularContexts: WindowContext[] = []
  for (let index = 0; index < windowCount; index += 1) {
    regularContexts.push(openRegularWindow(restoredSession.windows[index] ?? null, savedWindowStates[index]))
  }
  const primary = regularContexts[0]
  if (primary === undefined) throw new Error('The Aster window could not be created.')
  mainWindow = primary.win
  browser = primary.browser
  // One menu for the process. A row sends its action to the focused window, so File > New tab acts on
  // the window a person is using rather than on whichever window was created first. `refreshAppMenu`
  // rebuilds it when the recorder changes the File row's label.
  refreshAppMenu = installAppMenu
  installAppMenu()
  // The shell draws the extension buttons, and their icons are crx:// urls on the *shell's* session;
  // registering only the page session's left every icon a 404 in split layout.
  ElectronChromeExtensions.handleCRXProtocol(primary.win.webContents.session)
  history = new HistoryStore(join(app.getPath('userData'), 'history.jsonl'))
  favicons = new FaviconStore(join(app.getPath('userData'), 'favicons'), {
    fetchIcon: async (url) => {
      // The icon is a picture the page asked for, from a server the page named. The same Chromium
      // network stack the page uses fetches it, so proxies and certificates behave the same way twice.
      const response = await net.fetch(url, { signal: AbortSignal.timeout(8_000), redirect: 'follow' })
      if (!response.ok) return null
      const buffer = await response.arrayBuffer()
      return { bytes: new Uint8Array(buffer) }
    }
  })
  siteSearch = new SiteSearchStore(join(app.getPath('userData'), 'site-search.json'))
  search = new SearchStore(join(app.getPath('userData'), 'search.json'))
  skills = new SkillsStore(join(app.getPath('userData'), 'skills'))
  market = new SkillMarket({
    file: join(app.getPath('userData'), 'skill-market.json'),
    skills
  })
  const importedHistoryPath = join(app.getPath('userData'), 'history-imported.jsonl')
  suggestions = new SkillSuggestions({
    file: join(app.getPath('userData'), 'skill-suggestions.json'),
    chatsDirectory: join(app.getPath('userData'), 'chats'),
    visits: () => [
      ...(history?.list({ limit: 1_000 }) ?? []).map((visit) => ({ url: visit.url, visitedAt: visit.visitedAt })),
      // Imported visits are evidence too, and they arrive in one batch: learning from them immediately is
      // what makes "after an import, learn" true rather than "after the next idle hour".
      ...loadImportedHistory(importedHistoryPath).records.map((record) => ({
        url: record.url,
        visitedAt: record.visitedAt
      }))
    ],
    onChange: (view) => broadcast({ type: 'suggestions', state: view })
  })
  // Within the first minute, once: the ledger reads chat files, and doing it on the first frame would
  // compete with the window opening for a fact nobody is looking at yet.
  setTimeout(() => void suggestions?.learn(), 1_500).unref()
  const bootSkillsSettings = settings.getSkillsSettings()
  if (bootSkillsSettings.skillsMarketUrl !== '') {
    void market.refresh(bootSkillsSettings.skillsMarketUrl).then((view) => {
      market?.autoUpdate(bootSkillsSettings.skillsMarketUrl)
      broadcast({ type: 'market', view })
    })
  }
  permissions = new PermissionStore(join(app.getPath('userData'), 'permissions.json'))
  // Read through the settings store rather than copied: a toggle changed while a tab is open has
  // to take effect on the next title, not on the next launch.
  // Applied at startup and again whenever it changes. `setProxy` is a promise and its failure is
  // not fatal: an unreachable proxy is a page that will not load, not an app that will not open.
  applyProxyToSessions()

  // Before the session is restored: restored tabs are created by BrowserManager, and each one has to
  // reach the extension library as it exists. A setup that failed leaves extension support off, which
  // settings reports; the browser itself keeps working.
  await setUpExtensions()
  // The recorder is not a second navigation listener: the manager already sees every load, and a step is what
  // `recordStep` says it is. Connecting them here keeps both modules free of each other's vocabulary.
  recorder = new SkillRecorderSession()
  // The panel follows the same event; the menu's label is a second reader, so it is told too. The
  // manager's per-window recording sink is configured in `configureBrowser`, not here: a single
  // global sink would send a second regular window's steps to the same recorder by accident.
  recorder.sink = (event) => {
    broadcast(event)
    refreshAppMenu?.()
  }
  for (const context of regularContexts) openInitial(context)
  // The window that had the keyboard last launch answers "most recent regular" for the first routed
  // link, rather than whichever window happened to be constructed last.
  const restoredActive =
    regularContexts[Math.min(restoredSession.activeWindow, regularContexts.length - 1)] ?? primary
  windows.touch(restoredActive.win.id)

  // The regular windows as the agent, remote access and activity see them. Morphing the window set at
  // runtime is safe: the router reads the registry on every call, so a window opened later is visible.
  browserRouter = new BrowserRouter(windows, () => ensureRegularWindow().browser)
  const router = browserRouter
  // Sign-in tracking runs on the browsing session: a private window's cookies are not a record this
  // app writes anywhere. The blank probe gets a throwaway partition each time, so its "stranger" view
  // cannot inherit a cookie from a previous probe.
  signIns = new SignIns(
    pageSession(),
    new SignInsStore(join(app.getPath('userData'), 'signins.json')),
    {
      changed: (rows) => broadcast({ type: 'signins', rows }),
      isOpen: (site) =>
        windows.all().some((entry) =>
          entry.value.browser.listTabs().some((tab) => {
            const visited = siteOfUrl(tab.url)
            return visited !== null && siteMatches(visited, [site])
          })
        ),
      open: (url) => {
        void browser?.createTab({ url, active: true })
      },
      probe: (url) => readPageIdentity(pageSession(), url),
      probeBlank: (url) => readPageIdentity(blankSession(), url),
      notify: (row, kind) => {
        if (!Notification.isSupported()) return
        const chinese = pageLanguage() === 'zh-CN'
        const note = new Notification({
          title: chinese
            ? kind === 'ended'
              ? `已退出 ${row.site} 的登录`
              : `${row.site} 的登录即将过期`
            : kind === 'ended'
              ? `Signed out of ${row.site}`
              : `Your sign-in to ${row.site} ends soon`,
          body: chinese
            ? kind === 'ended'
              ? '打开站点重新登录。'
              : '到期后无法自动续期，届时需要重新登录。'
            : kind === 'ended'
              ? 'Open the site to sign in again.'
              : 'It cannot be renewed when it ends; sign in again then.',
          silent: true
        })
        note.on('click', () => signIns?.open(row.site))
        note.show()
      },
      onBattery: () => powerMonitor.isOnBatteryPower()
    }
  )
  signIns.install()
  router.setNetworkLog(networkLog)
  router.setMediaHost({
    list: (tabId) => mediaManager?.list(tabId) ?? [],
    download: async (tabId, input) => {
      if (mediaManager === null) throw new Error('Media downloads are not available.')
      if (tabId === undefined) throw new Error('Open the page in a tab first.')
      if (input.itemId !== undefined) {
        const id = await mediaManager.downloadItem(tabId, input.itemId, input.quality ?? 'best')
        const row = downloads?.get(id)
        return {
          ...(row !== undefined ? { filename: row.filename } : {}),
          message:
            'The media download was started. It appears in Aster\'s Downloads list with its progress.'
        }
      }
      const outcome = await mediaManager.downloadPage(tabId, input.url ?? '', input.quality ?? 'best')
      switch (outcome.kind) {
        case 'none':
          return { message: outcome.message }
        case 'started': {
          const row = downloads?.get(outcome.id)
          return {
            ...(row !== undefined ? { filename: row.filename } : {}),
            message:
              'The media download was started. It appears in Aster\'s Downloads list with its progress.'
          }
        }
      }
    },
    run: (tabId, program, args) => {
      if (mediaManager === null) throw new Error('Media tools are not available.')
      return mediaManager.runCommand(tabId, program, args)
    }
  })
  // The menu's recording row is built after the recorder exists; `refreshAppMenu` keeps it current.
  refreshAppMenu?.()

  // The idle sweep asks each page whether it holds unsent input first: that condition lives in the DOM,
  // and a sweep that cannot see it either spares every tab with a chat box or closes over the one field
  // somebody was halfway through. The probe runs on the same minute as the sweep, not more often.
  setInterval(() => {
    void router.refreshInputHolding()
  }, 60_000).unref()

  // The idle sweep. One timer for the whole app, and it does nothing when the setting is 0 - which
  // is the default, so an untouched install never pays for the feature.
  setInterval(() => router.suspendIdleTabs(), 60_000).unref()

  agent = new AgentHost(router, settings, (event) => {
    // A run that ended, well or badly, takes its dock and glow with it. The state event is the one
    // place that knows both, so the tracker is told before the renderer sees the new state.
    const stateEvent = event as { type?: unknown; state?: AgentState }
    const endedRun = agentRun.view()
    if (stateEvent.type === 'agent' && (stateEvent.state?.status === 'idle' || stateEvent.state?.status === 'error')) {
      agentRun.finish()
      if (stateEvent.state?.status === 'idle' && endedRun.active) {
        notifyFinished(endedRun.startedAt, stateEvent.state)
        offerRunTabs(stateEvent.state)
      } else if (stateEvent.state?.status === 'error') {
        setRunTabsOffer(null)
      }
    }
    broadcast(event)
    // A finished reply is the moment a second occurrence becomes visible: re-read the chat files then,
    // rather than polling them while somebody is typing.
    const typed = event as { type?: unknown; state?: { status?: unknown } }
    if (typed.type === 'agent' && typed.state?.status === 'idle') {
      setTimeout(() => void suggestions?.learn(), 250).unref()
    }
  }, search)
  // The host announces what the agent is doing to a tab; the manager owns the state and the push. Neither
  // knows the other's job, and no third place computes a state.
  agent.presence = (tabId, event) => router.applyPresence(tabId, event)
  agent.activity = (phase, method, params, result) => {
    if (phase === 'start') agentRun.noteTool(method, params)
    else agentRun.noteResult(method, result)
  }
  agentRun.onChange = () => {
    for (const entry of windows.all()) entry.value.browser.agentRunChanged()
  }

  // ── Skills that run on their own schedule ────────────────────────────────────────────────────
  // Each skill's habit is in its own file (`schedule:` frontmatter); the last run per skill is here.
  // The app's start is the first check: an occurrence that came due while it was closed runs once,
  // never once per missed day. A prompt is how any skill runs, so the agent panel shows it like a run
  // the person asked for.
  skillScheduleRunner = new SkillScheduleRunner({
    file: join(app.getPath('userData'), 'skill-schedules.json'),
    readSkills: () => {
      const store = skills
      if (store === null) return []
      return store.list().map((row) => ({
        name: row.name,
        updatedAt: row.updatedAt,
        content: (() => {
          try {
            return store.read(row.name)
          } catch {
            return ''
          }
        })()
      }))
    },
    run: async (skill) => {
      if (agent === null) throw new Error('The agent is not running.')
      const text = pageLanguage() === 'zh-CN' ? `定时运行技能「${skill.name}」。` : `Run the skill “${skill.name}” as scheduled.`
      const result = await agent.prompt({ text, skill: skill.name })
      if (result?.accepted === false) throw new Error('The agent did not accept the run.')
    }
  })
  setTimeout(() => void skillScheduleRunner?.tick(), 20_000).unref()
  setInterval(() => void skillScheduleRunner?.tick(), SCHEDULE_TICK_MS).unref()

  writeRuntimeRecord()
  agent.start()
  void reconcileRestoredTabOwners().catch((error: unknown) => {
    console.warn(`[tabs] owner reconciliation skipped: ${error instanceof Error ? error.message : String(error)}`)
  })

  // What this launch was asked to open (default browser, "Open with"). Windows and Linux hand it as an
  // argument; the Mac sends open-url, which this build's platforms do not use.
  for (const url of launchTargets(appArguments(process.argv, process.defaultApp === true), process.cwd(), isOpenableFile)) {
    openFromSystem(url)
  }

  // Remote access is set up before the IPC layer so Settings' first read finds it ready, and it is
  // never started by a page: only the settings handlers below turn it on.
  if (settings === null || profiles === null) throw new Error('the settings and profiles stores are not ready')
  const activitySettings = settings
  activityRuntime = new ActivityRuntime(join(app.getPath('userData'), 'activity-trace.db'), {
    settings: () => ({ excludedSites: activitySettings.getActivityExcludedSites() }),
    frontTab: () => router.frontTabId(),
    tab: (id) => router.traceTab(id),
    agentDriven: (id) => router.agentDriven(id),
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    execute: async (tabId, code) => {
      const contents = router.webContentsOf(tabId)
      if (contents === null || contents.isDestroyed()) return null
      return contents.executeJavaScriptInIsolatedWorld(ACTIVITY_WORLD, [{ code }])
    },
    interpret: async (request) => {
      if (agent === null) throw new Error('Configure a model provider first.')
      return agent.activityInterpret(request)
    },
    locale: () => pageLanguage(),
    // Notes arrive while the Activity page may be open. The page is a static document, so there is
    // nothing to push into it; reloading under a reader would lose their scroll. They reload when ready.
    changed: () => undefined
  })
  // The system's own idle signal, not a heuristic: suspend and lock-screen end the session at the
  // moment attention stops, so the time spent away is not attributed to the last page.
  powerMonitor.on('suspend', () => activityRuntime?.suspend())
  powerMonitor.on('lock-screen', () => activityRuntime?.suspend())
  activityRuntime.start()
  const remoteSettings = settings
  const remoteProfiles = profiles
  auditLog = new AuditLog(join(app.getPath('userData'), AUDIT_LOG_FILE))
  const secrets = new RemoteSecretStore(join(app.getPath('userData'), 'remote', 'secrets'), {
    available: () => safeStorage.isEncryptionAvailable(),
    seal: (text) => safeStorage.encryptString(text),
    unseal: (sealed) => safeStorage.decryptString(sealed)
  })
  remote = new RemoteAccess({
    dir: join(app.getPath('userData'), 'remote'),
    settings: {
      get: () => remoteSettings.get(),
      update: (patch) => remoteSettings.patch(patch)
    },
    profiles: {
      has: (id) => remoteProfiles.has(id),
      create: (name) => remoteProfiles.create(name)
    },
    // The router lists regular windows only; a private or Little window is not a tab a remote session
    // can name, and the profile check in remote-tools narrows it further.
    browser: router,
    activity: ({ phase, tabId, ok }) => {
      // An outside client is not the built-in agent, but it drives the same page: presence makes the
      // dock and edge honest, and nothing here activates a tab or moves the window.
      if (phase === 'start') router.applyPresence(tabId, 'task:start')
      else router.applyPresence(tabId, ok ? 'task:finish' : 'task:fail')
    },
    secrets,
    fetch: (url, init) => net.fetch(url, init),
    platform: process.platform,
    arch: process.arch,
    audit: (input) => auditLog?.append(input),
    log: (line) => console.log(`[remote] ${line}`),
    settingsChanged: () => broadcast({ type: 'settings', settings: remoteSettings.publicPath() })
  })
  remote.start()

  registerIpc()
}

function registerIpc(): void {
  const browserFor = (event: Electron.IpcMainInvokeEvent): BrowserManager | null =>
    contextOfEvent(event)?.browser ?? browser
  const windowFor = (event: Electron.IpcMainInvokeEvent): BrowserWindow | null =>
    contextOfEvent(event)?.win ?? mainWindow

  ipcMain.handle('aster:window:minimize', (event) => windowFor(event)?.minimize())
  ipcMain.handle('aster:window:maximize', (event) => {
    const win = windowFor(event)
    if (win?.isMaximized()) win.unmaximize()
    else win?.maximize()
    return win?.isMaximized() ?? false
  })
  ipcMain.handle('aster:window:close', (event) => windowFor(event)?.close())
  ipcMain.handle('aster:window:fullscreen', (event) => {
    const win = windowFor(event)
    if (win === null) return false
    const next = !win.isFullScreen()
    win.setFullScreen(next)
    return next
  })
  ipcMain.handle('aster:window:new', () => {
    openNewRegularWindow()
    return true
  })
  // What kind of window asked. The renderer hides the agent surface in a private window; nothing in
  // the page can change this answer.
  ipcMain.handle('aster:window:kind', (event) => contextOfEvent(event)?.kind ?? 'regular')
  ipcMain.handle('aster:little:moveToAster', (event) => {
    const context = contextOfEvent(event)
    return context === null ? false : moveLittleToRegular(context)
  })
  ipcMain.handle('aster:app:quit', () => app.quit())
  ipcMain.handle('aster:window:isMaximized', (event) => windowFor(event)?.isMaximized() ?? false)

  ipcMain.handle('aster:tabs:list', (event) => browserFor(event)?.listTabs() ?? [])
  ipcMain.handle('aster:tabs:create', (event, options: CreateTabOptions) => browserFor(event)?.createTab(options))
  ipcMain.handle('aster:tabs:activate', (event, id: number) => browserFor(event)?.activate(id))
  ipcMain.handle('aster:tabs:close', (event, id: number) => browserFor(event)?.closeTab(id))
  ipcMain.handle('aster:tabs:replay', (event, urls: string[], activeIndex: number) => {
    browserFor(event)?.reopenUserTabs(urls, activeIndex)
    return true
  })
  ipcMain.handle('aster:tabs:navigate', (event, id: number | undefined, input: string) => browserFor(event)?.navigate(id, input))
  ipcMain.handle('aster:tabs:back', (event, id?: number) => browserFor(event)?.goBack(id))
  ipcMain.handle('aster:tabs:forward', (event, id?: number) => browserFor(event)?.goForward(id))
  ipcMain.handle('aster:tabs:reload', (event, id?: number) => browserFor(event)?.reload(id))
  ipcMain.handle('aster:tabs:stop', (event, id?: number) => browserFor(event)?.stop(id))
  ipcMain.handle('aster:tabs:peek', (event, id: number) => browserFor(event)?.peekCapture(id) ?? null)
  ipcMain.handle('aster:tabs:setSplit', (event, id: number | null) => browserFor(event)?.setSplit(id) ?? null)
  ipcMain.handle('aster:tabs:splitId', (event) => browserFor(event)?.splitTabId() ?? null)
  ipcMain.handle('aster:tabs:takeOver', (event, id: number) => browserFor(event)?.takeOverTab(id) ?? null)
  ipcMain.handle('aster:tabs:handBack', (event, id: number) => browserFor(event)?.handBackTab(id) ?? null)
  ipcMain.handle('aster:tabs:move', (event, id: number, target: DropTarget) => browserFor(event)?.moveTab(id, target) ?? false)
  ipcMain.handle('aster:tabs:setPinned', (event, id: number, pinned: boolean) => browserFor(event)?.setTabPinned(id, pinned) ?? null)
  ipcMain.handle('aster:groups:list', (event) => browserFor(event)?.listGroups() ?? [])
  ipcMain.handle('aster:groups:create', (event, name: string, color: string) => browserFor(event)?.createGroup(name, color) ?? null)
  ipcMain.handle('aster:groups:setName', (event, id: string, name: string) => browserFor(event)?.renameGroup(id, name) ?? [])
  ipcMain.handle('aster:groups:setColor', (event, id: string, color: string) => browserFor(event)?.setGroupColor(id, color) ?? [])
  ipcMain.handle('aster:groups:setCollapsed', (event, id: string, collapsed: boolean) =>
    browserFor(event)?.setGroupCollapsed(id, collapsed) ?? []
  )
  ipcMain.handle('aster:groups:remove', (event, id: string) => browserFor(event)?.removeGroup(id) ?? [])
  // Organising tabs: "suggest" reads and returns, "apply" writes, "undo" puts back. Three handlers rather
  // than one with a mode flag, because a single entry point that can both read and write is one where
  // "just show me" and "do it" look the same from the outside.
  /**
   * The organise port: a proposal speaks **tab ids**, `assignGroup` speaks **webContents ids**.
   *
   * Found in a window: the first apply moved three of six tabs, because tab ids and webContents ids
   * happen to run 1,2,3 for a while and then diverge - so the first few matched and the rest were
   * silently skipped. A silent skip is the worst shape here: the group exists, the sidebar draws it,
   * and half the tabs that should be in it are not.
   */
  const ports = new WeakMap<BrowserManager, OrganizePort>()
  const organizePortOnce = (manager: BrowserManager): OrganizePort => {
    const existing = ports.get(manager)
    if (existing !== undefined) return existing
    const made: OrganizePort = {
      listTabs: () => manager.listTabs(),
      listGroups: () => manager.listGroups(),
      createGroup: (name, color) => manager.createGroup(name, color),
      assignGroup: (tabIds, groupId) =>
        manager.assignGroup(
          tabIds
            .map((id) => manager.webContentsOf(id)?.id)
            .filter((id): id is number => id !== undefined),
          groupId
        ),
      removeGroup: (id) => manager.removeGroup(id)
    }
    ports.set(manager, made)
    return made
  }

  ipcMain.handle('aster:organize:suggest', async (event) => {
    const target = browserFor(event)
    if (target === null) return { ok: false, reason: 'no-tabs' }
    return organizeSessions.suggest(organizePortOnce(target), async (request) => {
      if (agent === null) throw new Error('The agent is not running.')
      return (await agent.organizeTabs(request)).text
    })
  })
  ipcMain.handle('aster:organize:apply', (event) => {
    const target = browserFor(event)
    return target === null ? { ok: false, reason: 'no-tabs' } : organizeSessions.apply(organizePortOnce(target))
  })
  ipcMain.handle('aster:organize:undo', (event) => {
    const target = browserFor(event)
    return target === null ? { ok: false, restored: 0 } : organizeSessions.undo(organizePortOnce(target))
  })
  // Same call as takeOver, so a failure here fails through the same throw path the UI already
  // renders. Registered only under ASTER_TEST_HOOKS=1: with the variable unset the channel
  // does not exist and invoke rejects, which is what makes the hook provably absent.
  if (process.env.ASTER_TEST_HOOKS === '1') {
    ipcMain.handle('aster:tabs:debugTakeOver', (event, id: number) => browserFor(event)?.takeOverTab(id) ?? null)
  }

  ipcMain.handle('aster:layout:setContentBounds', (event, bounds) => browserFor(event)?.setContentBounds(bounds))
  ipcMain.handle('aster:layout:setPageHidden', (event, hidden: boolean) => browserFor(event)?.setPageHidden(hidden))

  ipcMain.handle('aster:agent:prompt', (event, request: PromptRequest) => {
    // The site is filled here, not by the renderer: main knows which page the tab has actually loaded,
    // and the suggestion ledger counts requests per site from the record rather than from the message.
    // A private page contributes nothing here - `siteOfTab` is where that promise is kept, because this
    // value is written into the chat file and fed to site learning. The tab comes from the sending
    // window's own manager and never from `router.listTabs()`: the router flattens regular windows
    // only, so it would answer "not private" for exactly the tab this is about and the hostname would
    // quietly go back to being written down. The id itself is the renderer's word: main does not treat
    // it as true just because the panel does not send one today - the same rule as #41 and #49.
    const manager = browserFor(event)
    const tabs = manager?.listTabs() ?? []
    const tab = request?.activeTabId == null ? undefined : tabs.find((entry) => entry.id === request.activeTabId)
    const site = siteOfTab(tab)
    // The same promise, counted separately: a reference chip carries a url and a title, and the panel
    // seeds one for the page the composer was opened on, so a private page would otherwise be written
    // down by that field after `site` was fixed. Dropped whole - an empty reference is still a record.
    const privateIds = new Set(tabs.filter((entry) => entry.private === true).map((entry) => entry.id))
    const references = withoutPrivateReferences(request?.references, privateIds)
    const runRequest: PromptRequest = { ...request }
    if (site !== undefined) runRequest.site = site
    if (references === undefined) delete runRequest.references
    else runRequest.references = references
    return agent?.prompt(runRequest).then((answer) => {
      if (!answer.queued) {
        setRunTabsOffer(null)
        agentRun.begin(Date.now())
      }
      return answer
    })
  })
  ipcMain.handle('aster:agent:stop', async () => {
    // Settle, stop, settle again - and every word of that is load-bearing.
    //
    // The first settle is what the person sees: the child takes about two seconds to acknowledge a stop, and a
    // tab that keeps saying "Working" for those two seconds is the complaint this started from. It is safe to
    // settle first because the table refuses a late `task:finish` on a stopped tab (`no-round-running`), so a
    // tool that was mid-flight cannot flip it back.
    //
    // The second settle catches the one tab the first pass could not have known about: a tool call that started
    // in the window between the click and the stop actually landing.
    const before = browserRouter?.settlePresenceAfterStop() ?? 0
    await agent?.stop()
    const after = browserRouter?.settlePresenceAfterStop() ?? 0
    return before + after
  })
  ipcMain.handle('aster:agent:stopSubagent', (_event, input: { callId: string; index: number }) =>
    agent?.stopSubagent(input) ?? false
  )
  /**
   * Switching the runner, and remembering what took.
   *
   * The record is written **after** the switch answers, never on the click, and what it records is the
   * engine and model in the returned state - where the switch landed. That pair becomes both the
   * engine new chats start on and that engine's last-used model, in one write. `rememberEngineSwitch`
   * carries the reasoning; it lives outside this file so the refused-switch case can be tested without
   * an Electron runtime.
   */
  ipcMain.handle('aster:agent:switchEngine', async (_event, input: { engineId: string; model: string; effort?: string | null }) => {
    // Captured here: the module-level store is a `let`, and a closure that read it later would not be
    // the one this switch started with.
    const store = settings
    return rememberEngineSwitch({
      // No agent process yet (a window that opened before the first prompt) is a switch with nothing
      // to do, not an error the click has to report.
      run: () => agent?.switchEngine(input) ?? Promise.resolve(undefined),
      engine:
        store === null
          ? null
          : {
              current: () => ({
                defaultEngine: store.getDefaultEngine(),
                engineModels: store.getEngineModels()
              }),
              record: (engineId, model) => store.rememberEngine(engineId, model)
            },
      // The composer reads settings from this push. Without it the tag would be right on disk and
      // stale on screen until the next window, on a switch that has just finished.
      publish: () => {
        if (store) broadcast({ type: 'settings', settings: store.publicPath() })
      }
    })
  })
  ipcMain.handle('aster:agent:sendNow', (_event, id: string) => agent?.sendNow(id))
  ipcMain.handle('aster:agent:state', () => agent?.state())
  // The explicit re-ask for CLI detection: a person who just installed a command must not wait out a cache.
  ipcMain.handle('aster:agent:refreshEngines', () => agent?.refreshEngines() ?? null)
  ipcMain.handle('aster:mcp:states', () => agent?.mcpStates() ?? { states: [], problem: null })
  ipcMain.handle('aster:mcp:reload', () => agent?.reloadMcp() ?? { states: [], problem: null })
  ipcMain.handle('aster:agent:chats', () => agent?.chats() ?? [])
  ipcMain.handle('aster:agent:chatNew', () => agent?.chatNew())
  ipcMain.handle('aster:agent:chatOpen', (_event, id: string) => agent?.chatOpen(id))
  ipcMain.handle('aster:agent:chatRename', (_event, id: string, name: string) => agent?.chatRename(id, name))
  ipcMain.handle('aster:agent:chatDelete', async (_event, id: string) => {
    // The folder belongs to the conversation: one delete, one cleanup. Kept synchronous before the
    // agent's answer so a renderer that reloads immediately cannot re-read a half-deleted draft.
    clearDraftMedia(join(app.getPath('userData'), DRAFT_MEDIA_ROOT), id)
    const next = await agent?.chatDelete(id)
    // A chat can die while the process is running. Reusing the startup reconciliation here is the
    // only extra call needed; without it the deleted conversation's tabs stay unreadable until restart.
    try {
      await reconcileRestoredTabOwners()
    } catch (error) {
      console.warn(`[tabs] owner reconciliation after chat delete skipped: ${error instanceof Error ? error.message : String(error)}`)
    }
    return next
  })
  // A branch copies the conversation up to one reply into a new chat; the source keeps its own file.
  ipcMain.handle('aster:agent:chatBranch', (_event, messageId: string, chatId?: string) =>
    agent?.chatBranch(messageId, chatId)
  )
  ipcMain.handle('aster:draft:put', (_event, input: { chatId: string; id: string; mediaType: string; data: string }) =>
    saveDraftMedia(join(app.getPath('userData'), DRAFT_MEDIA_ROOT), input.chatId, input)
  )
  ipcMain.handle('aster:draft:read', (_event, chatId: string, path: string) =>
    readDraftMedia(join(app.getPath('userData'), DRAFT_MEDIA_ROOT), chatId, path)
  )
  ipcMain.handle('aster:draft:clear', (_event, chatId: string) =>
    clearDraftMedia(join(app.getPath('userData'), DRAFT_MEDIA_ROOT), chatId)
  )
  ipcMain.handle('aster:permission:respond', (event, id: string, allowed: boolean, remember: boolean) =>
    browserFor(event)?.respondPermission(id, allowed, remember) ?? false
  )
  ipcMain.handle('aster:permission:list', (event) => browserFor(event)?.listPermissions() ?? [])
  ipcMain.handle('aster:permission:forget', (event, origin: string, action: ConfirmAction) =>
    browserFor(event)?.forgetPermission(origin, action)
  )
  ipcMain.handle('aster:settings:get', () => settings?.publicPath())
  // One way, no argument: the wizard says it is done, and there is nothing else to say. A channel that took a
  // boolean would let a renderer un-answer a question that has been answered.
  /**
   * Writing a language publishes it. A language is not one window's private value: the shell, the Little
   * Window and the native application menu all draw strings, and the menu was built once at startup with
   * the language of that moment. Broadcasting is the path the shell already listens on, so a reader who
   * picks a language in Settings does not have to reload to see it everywhere.
   */
  ipcMain.handle('aster:settings:language', (_event, language: string) => {
    const previous = settings?.getLanguage() ?? 'system'
    const written = settings?.setLanguage(language) ?? 'system'
    if (written !== previous) {
      broadcast({ type: 'settings', settings: settings?.publicPath() })
      installAppMenu()
    }
    return written
  })
  ipcMain.handle('aster:firstrun:done', () => settings?.markFirstRunDone() ?? false)
  /**
   * Importing from another browser: detection, preview and the run.
   *
   * Detection and preview are read in the Node worker, so opening Welcome never blocks on another
   * browser's Local State or a session file. The run is one at a time: a second request answers `busy`
   * instead of copying extension data and cookies over the first.
   */
  ipcMain.handle('aster:import:sources', () => runImportTask({ type: 'sources' }))
  ipcMain.handle('aster:import:preview', (_event, choice: unknown) => {
    if (typeof choice !== 'object' || choice === null) return null
    if (!('sourceId' in choice) || !isImportSourceId(choice.sourceId)) return null
    if (!('profileDir' in choice) || typeof choice.profileDir !== 'string') return null
    const dir = choice.profileDir
    if (dir === '' || dir === '.' || dir === '..' || /[\\/:]/.test(dir)) return null
    const sourceRoot = importSourceRoot(choice.sourceId)
    if (sourceRoot === null) return null
    return runImportTask({ type: 'preview', sourceRoot, profileDir: dir })
  })
  ipcMain.handle('aster:import:run', async (_event, raw: unknown) => {
    const request = importRequestOf(raw, DEFAULT_PROFILE_ID)
    if (request === null) return { status: 'refused' as const, message: '导入请求不完整。' }
    const release = acquireImport()
    if (release === null) {
      return { status: 'busy' as const, message: '已经有一个导入在进行，等它完成后再试。' }
    }
    try {
      const result = await new ImportCoordinator(importHost()).run(request)
      return { status: 'done' as const, result }
    } catch (error) {
      return {
        status: 'refused' as const,
        message: error instanceof Error ? error.message : String(error)
      }
    } finally {
      release()
    }
  })
  /**
   * The settings the surface edits - a different shape from `publicPath()`, which is about the agent
   * provider. Kept as one handler so the renderer never learns two conventions for "read my settings".
   */
  /**
   * Print, view-source and devtools all need the page *on screen*, which only main knows how to
   * find. The listener lives in its own module so the refusal cases can be tested without Electron;
   * this call is the whole of the wiring.
   */
  // The channel name is written here rather than passed in: the wiring gate reads literals, and a
  // channel it cannot see is a channel it cannot prove is handled.
  ipcMain.handle('aster:page:hang', (event, op: 'wait' | 'stop') =>
    browserFor(event)?.hangAction(op === 'stop' ? 'stop' : 'wait') ?? { stopped: false, reason: 'not-hanging' }
  )
  ipcMain.handle(
    'aster:page:command',
    // WebContents satisfies CommandableContents structurally; the interface names only the five
    // methods the commands use, so the cast is the type system asking to be told what it already is.
    createPageCommandListener((event) => {
      const context = contextOfEvent(event as Electron.IpcMainInvokeEvent)
      return (context?.browser.activePageContents() ?? null) as never
    })
  )
  ipcMain.handle('aster:proxy:read', () => settings?.getProxy() ?? null)
  ipcMain.handle('aster:proxy:write', (_event, patch: ProxySettings) => {
    const saved = settings?.setProxy(patch) ?? null
    if (saved !== null) {
      applyProxyToSessions(saved ?? undefined)
    }
    return saved
  })
  ipcMain.handle('aster:behaviour:read', () => settings?.getBehaviour() ?? null)
  ipcMain.handle('aster:behaviour:write', (_event, patch: Partial<BehaviourSettings>) => {
    const saved = settings?.setBehaviour(patch) ?? null
    // The page preload keeps this one as a boolean; a change has to reach pages that are already open.
    if (patch.openLinksInQuickLook !== undefined) {
      for (const entry of windows.all()) entry.value.browser.refreshLinkMode()
    }
    return saved
  })

  /**
   * A page reported a click on a link, because its preload was told the setting is on.
   *
   * The tab is resolved from the sender, never from the payload: a page may put anything in a payload,
   * and "which tab is this" is a fact only the process that owns the view can answer.
   */
  ipcMain.on(LINK_CLICK_CHANNEL, (event, payload: unknown) => {
    if (settings?.getBehaviour().openLinksInQuickLook !== true) return
    const report = linkClickReportOf(payload)
    if (report === null) return
    const manager = managerOfContents(event.sender.id)
    const tabId = manager?.tabIdOfWebContents(event.sender.id) ?? null
    if (tabId === null) return
    manager?.openQuickLookFromClick(tabId, report.url, report.rect)
  })
  ipcMain.handle('aster:routes:list', () => settings?.getBehaviour().routes ?? [])
  // Reachable from the tab context menu and from the palette. The snapshot comes back to the renderer so
  // `tabs:reopen` can undo it - one undo mechanism, not two.
  ipcMain.handle('aster:tabs:closeOthers', (event) => {
    const pinned = spaces?.state().pins.map((pin) => pin.url) ?? []
    return browserFor(event)?.closeOtherTabs(pinned) ?? { closed: 0, restorable: [] }
  })
  ipcMain.handle('aster:routes:add', (_event, input: RouteRuleInput) => {
    const current = settings?.getBehaviour().routes ?? []
    // Refused before it is stored, and the refusal says which part is wrong: a rule written into the file
    // but unable to match anything looks exactly like a rule that never matched, and by then the person
    // who typed it has no way to tell the two apart.
    const verdict = addRoute(current, input)
    if (!verdict.ok) return verdict
    return { ok: true as const, routes: settings?.setBehaviour({ routes: [...verdict.routes] }).routes ?? [] }
  })
  ipcMain.handle('aster:routes:remove', (_event, pattern: string) => {
    const current = settings?.getBehaviour().routes ?? []
    return settings?.setBehaviour({ routes: current.filter((rule) => rule.pattern !== pattern) }).routes ?? []
  })
  ipcMain.handle('aster:routes:resolve', (_event, url: string) => browser?.routeFor(url) ?? { action: 'leave', url })
  ipcMain.handle('aster:spaces:state', () => spaces?.state() ?? null)
  ipcMain.handle('aster:spaces:create', (_event, name: string, colour: string) => {
    const made = spaces?.create(name, colour) ?? null
    if (made !== null) broadcast({ type: 'profiles', profiles: profileState().profiles })
    return made
  })
  ipcMain.handle('aster:spaces:rename', (_event, id: string, name: string) => spaces?.rename(id, name) ?? null)
  ipcMain.handle('aster:spaces:remove', (_event, id: string) => {
    const removed = spaces?.remove(id) ?? false
    if (removed) broadcast({ type: 'profiles', profiles: profileState().profiles })
    return removed
  })
  ipcMain.handle('aster:spaces:activate', (_event, id: string) => spaces?.activate(id) ?? null)
  ipcMain.handle('aster:spaces:remember', (_event, id: string, urls: string[], activeIndex: number) =>
    spaces?.remember(id, urls, activeIndex) ?? null
  )
  ipcMain.handle('aster:spaces:setProfile', (_event, id: string, profileId: string) => {
    const moved = spaces?.setProfile(id, profileId) ?? null
    if (moved !== null) broadcast({ type: 'profiles', profiles: profileState().profiles })
    return moved
  })

  ipcMain.handle('aster:profiles:state', () => profileState())
  ipcMain.handle('aster:profiles:create', (_event, name: string) => {
    const made = profiles?.create(name) ?? null
    if (made !== null) {
      broadcast({ type: 'profiles', profiles: profileState().profiles })
      // A Profile made while remote access is on is a candidate for it; the surface re-reads.
      remote?.profilesChanged()
    }
    return made
  })
  ipcMain.handle('aster:profiles:rename', (_event, id: string, name: string) => {
    const renamed = profiles?.rename(id, name) ?? null
    if (renamed !== null) broadcast({ type: 'profiles', profiles: profileState().profiles })
    return renamed
  })
  ipcMain.handle('aster:profiles:remove', async (_event, id: string) => {
    const result = await removeProfile(id)
    // Removing the Profile remote access uses turns it off; a removed Profile is not a session's to keep.
    remote?.profilesChanged()
    return result
  })
  ipcMain.handle('aster:pins:list', () => spaces?.state().pins ?? [])
  ipcMain.handle('aster:pins:add', (_event, url: string, title: string) => spaces?.addPin(url, title) ?? null)
  ipcMain.handle('aster:pins:remove', (_event, id: string) => spaces?.removePin(id) ?? false)
  // Whether a tab is signed in, answered from the cookies of the session that tab actually uses - and answered
  // with the evidence, not just a badge: the only way a person can tell a wrong verdict from a right one is to
  // see what it was decided on.
  // The panel's initial read, and the push that keeps it current. Both carry a sequence number: a snapshot that
  // arrives after a newer push must not overwrite it, which is exactly what happens when a panel opens while
  // the agent is changing state.
  /**
   * Sleeping idle background tabs. The plan and every skip reason come from tab-sleep; this handler only
   * gathers the facts, executes the plan, and reports what happened - `slept` and `skipped` are counted
   * separately because "0 slept" alone cannot be told from "the planner is broken".
   */
  let previewCache: PreviewEntry[] = []
  let cpuState: CpuState = emptyCpuState
  let cpuWatch: NodeJS.Timeout | null = null

  ipcMain.handle('aster:sleep:run', (event, policy?: Partial<SleepPolicy>) => {
    const context = contextOfEvent(event)
    const manager = context?.browser ?? browser
    if (!manager) return { slept: [], skipped: [], review: [] }
    const merged: SleepPolicy = { ...DEFAULT_SLEEP_POLICY, ...(policy ?? {}) }
    const active = manager.activeTab()
    const candidates = manager.sleepCandidates(active === null ? null : active.id)
    const plan = planSleep(candidates, Date.now(), merged)
    const slept: Array<{ id: string; url: string }> = []
    const skipped = [...plan.skipped]
    const review: Array<{ id: string; why: string }> = []
    for (const entry of plan.sleep) {
      const current = candidates.find((candidate) => candidate.id === entry.id)
      // The second check at execution time: the plan is a moment old, and a tab that came back to the front
      // in between must not be unloaded under the person's cursor.
      if (!current || !stillSleepable(entry, current, merged)) {
        // Not a planner reason: the planner said yes a moment ago. Named here so the outcome can say why the
        // plan and the result differ, which is the difference this app keeps having to make visible.
        skipped.push({ id: entry.id, reason: 'not-idle-long-enough' })
        continue
      }
      if (manager.sleepTab(Number(entry.id), entry.url)) slept.push({ id: entry.id, url: entry.url })
      else skipped.push({ id: entry.id, reason: 'already-asleep' })
    }
    if (slept.length > 0) {
      if (context !== null) {
        sendTo(context, {
          type: 'tabs',
          tabs: manager.listTabs(),
          activeId: manager.activeTab()?.id ?? null,
          groups: manager.listGroups()
        })
      }
    }
    return { slept, skipped, review }
  })

  /** One page's first screen for the hover card, captured on demand and kept in main's small cache. */
  /**
   * What can honestly be said about the connection a tab is on.
   *
   * The certificate and Chromium's verdict are read here and turned into a value in site-trust; the renderer
   * draws it. `SiteTrust`'s `unknown` branch has no `secure` field, so "we could not tell" cannot be rendered
   * as a padlock without narrowing the type first.
   */
  /**
   * The search engine's suggestions for what the address bar has typed.
   *
   * Bounded by the module's own timeout, and it answers [] rather than throwing: the address bar shows local
   * results first, and a suggestion service that is slow or down must not turn into an error on that line.
   */
  ipcMain.handle('aster:suggest:query', async (_event, query: string) => {
    if (typeof query !== 'string' || !worthSuggesting(query)) return []
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), SUGGESTION_TIMEOUT_MS)
    try {
      const asFetchLike = fetch as unknown as Parameters<typeof fetchSuggestions>[0]
      return await fetchSuggestions(asFetchLike, query, { signal: controller.signal })
    } catch {
      // A failed suggestion is indistinguishable from no suggestion on this surface, and that is the point:
      // the address bar has its own results to show.
      return []
    } finally {
      clearTimeout(timer)
    }
  })
  
  ipcMain.handle('aster:site:trust', async (_event, tabId: number) => {
    const manager = managerOfTab(tabId)
    const info = manager?.getTab(tabId)
    if (!info) return siteTrust({ url: null, certificate: null, verification: null, checkedAt: Date.now() })
    const webContents = manager?.webContentsOf(tabId) ?? null
    let certificate: CertificateFacts | null = null
    let verification: string | null = null
    try {
      // The fork's API, not in this SDK's typings: cast narrowly and check for the function rather than
      // assuming it. Absent, every answer is 'unknown' - which site-trust is built to say out loud.
      const prober = webContents?.session as unknown as {
        getCertificateVerificationResult?: (url: string) => Promise<{
          verificationResult?: string
          certificate?: CertificateFacts
        }>
      }
      const chain = typeof prober.getCertificateVerificationResult === 'function'
        ? await prober.getCertificateVerificationResult(info.url)
        : null
      verification = chain?.verificationResult ?? null
      certificate = chain?.certificate ?? null
    } catch {
      // A failure to ask is not a failure to verify: both leave `verification` null, and site-trust says
      // "we do not know" rather than leaning either way.
    }
    return siteTrust({ url: info.url, certificate, verification, checkedAt: Date.now() })
  })
  ipcMain.handle('aster:preview:get', async (_event, tabId: number) => {
    const manager = managerOfTab(tabId)
    if (!manager) return null
    const info = manager.getTab(tabId)
    if (!info || !canPreview(info.url)) return null
    const cached = previewFor(previewCache, info.url)
    if (cached) return cached
    const dataUrl = await manager.capturePage(tabId, PREVIEW_WIDTH)
    if (dataUrl === null) return null
    const entry = toPreviewEntry(info.url, dataUrl, Date.now(), PREVIEW_WIDTH)
    if (entry !== undefined) previewCache = upsertPreview(previewCache, entry)
    return previewFor(previewCache, info.url)
  })

  /**
   * Watching for a page that eats CPU. Only pages that stay above the threshold are reported, and a page that
   * recovers is reported as recovered - an alarm nobody can cancel is a banner the person learns to ignore.
   */
  ipcMain.handle('aster:cpu:watch', (_event, thresholds?: Partial<CpuThresholds>) => {
    const merged: CpuThresholds = { ...DEFAULT_CPU_THRESHOLDS, ...(thresholds ?? {}) }
    cpuWatch?.close()
    cpuWatch = setInterval(() => {
      if (!browser) return
      const now = Date.now()
      const samples: CpuSample[] = []
      for (const metric of app.getAppMetrics()) {
        let tabId: number | null = null
        for (const entry of windows.regular()) {
          tabId = entry.value.browser.tabIdOfProcess(metric.pid)
          if (tabId !== null) break
        }
        if (tabId === null) continue
        samples.push({ id: String(tabId), cpuPercent: metric.cpu.percentCPUUsage, at: now })
      }
      for (const sample of samples) {
        const evaluation = evaluateCpu(cpuState, sample, merged)
        cpuState = evaluation.state
        if (evaluation.alarming.length > 0 || evaluation.recovered.length > 0) {
          broadcast({ type: 'event', event: { app: 'cpu', alarming: evaluation.alarming, recovered: evaluation.recovered } })
        }
      }
    }, 5_000)
    return undefined
  })

  ipcMain.handle('aster:agent:presence', (event) => browserFor(event)?.presenceSnapshot() ?? { seq: 0, tabs: {} })
  ipcMain.handle('aster:agent:runTabs', () => runTabsOffer)
  ipcMain.handle('aster:agent:closeRunTabs', (_event, replyId: string) => {
    const offer = runTabsOffer
    if (offer === null || offer.replyId !== replyId) return { closed: 0, restorable: [] }
    setRunTabsOffer(null)
    return browserRouter?.closeRunTabs(offer.tabIds) ?? { closed: 0, restorable: [] }
  })
  ipcMain.handle('aster:agent:keepRunTabs', (_event, replyId: string) => {
    if (runTabsOffer === null || runTabsOffer.replyId !== replyId) return false
    setRunTabsOffer(null)
    return true
  })
  /** The tracked sign-ins: the settings list, and the actions a row can take. */
  ipcMain.handle('aster:signins:list', () => signIns?.rows() ?? [])
  ipcMain.handle('aster:signins:remove', (_event, site: string) => signIns?.remove(site) ?? [])
  ipcMain.handle('aster:signins:check', async (_event, site?: string) => {
    if (signIns === null) return []
    if (typeof site === 'string' && site !== '') await signIns.checkSite(site)
    else await signIns.scan()
    return signIns.rows()
  })
  ipcMain.handle('aster:signins:renew', (_event, site: string) => signIns?.renewNow(site) ?? [])
  ipcMain.handle('aster:signins:keepAlive', (_event, site: string, keepAlive: boolean) =>
    signIns?.setKeepAlive(site, keepAlive === true) ?? []
  )
  ipcMain.handle('aster:signins:open', (_event, site: string) => {
    signIns?.open(site)
    return true
  })
  ipcMain.handle('aster:login:state', async (_event, tabId?: number) => {
    const record = tabId === undefined ? browser?.activeTab() ?? null : managerOfTab(tabId)?.getTab(tabId) ?? null
    if (record === null) return null
    const url = record.url
    const target = url === '' ? electronSession.defaultSession : webSession ?? electronSession.defaultSession
    const raw = await target.cookies.get({ url }).catch(() => [])
    // Redacted before anything else touches them: after this line the values do not exist in this process.
    const meta = redactCookies(raw)
    // Seconds, not milliseconds - Electron reports expiry that way, and mixing them makes every cookie look
    // like it expires in fifty thousand years.
    return inferLoginState(meta, Math.floor(Date.now() / 1000))
  })
  ipcMain.handle('aster:activity:health', () => activity?.health() ?? null)
  ipcMain.handle('aster:activity:list', (_event, limit?: number) => activity?.list(limit ?? 200) ?? [])
  ipcMain.handle('aster:activity:clear', () => {
    activity?.clear()
    return []
  })
  ipcMain.handle('aster:activity:open', (event) => browserFor(event)?.createTab({ url: 'aster://activity' }) ?? null)
  ipcMain.handle('aster:downloads:list', () => downloads?.list() ?? [])
  ipcMain.handle('aster:downloads:open', (event) => browserFor(event)?.createTab({ url: 'aster://downloads' }) ?? null)
  ipcMain.handle('aster:media:list', (event, tabId?: number) => {
    const id = tabId ?? browserFor(event)?.activeTab()?.id
    return id === undefined ? [] : mediaManager?.list(id) ?? []
  })
  ipcMain.handle('aster:media:download', async (_event, tabId: number, itemId: string, quality: MediaQuality) => {
    if (mediaManager === null) return { ok: false, error: 'Media downloads are not available.' }
    try {
      const id = await mediaManager.downloadItem(tabId, itemId, quality)
      return { ok: true, id }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('aster:media:tools', () => mediaManager?.toolsState() ?? { ready: false, installing: null, versions: {} })
  /**
   * What clearing would cost, read now rather than remembered.
   *
   * The cache size and the cookie count are the two that can only be read from Electron, so both
   * are here; the two file-backed counts come from their stores. A count of 0 has to mean "there
   * was nothing", which is why this never estimates.
   */
  /**
   * Ask the feed whether there is something newer.
   *
   * The url comes from the renderer so the field can be edited without a restart, and it is required
   * to be http(s): a `file:` url here would read the local disk on behalf of a text field.
   */
  const adblockState = (): AdblockReport => {
    const state = adblock?.get() ?? { enabled: false, rules: [], allowlist: [] }
    return {
      ...state,
      blocked: blockedTotal(),
      subscriptions: subscriptions?.report() ?? { lists: [], updated: null, failures: [] }
    }
  }

  /**
   * Is this app the default browser, and if not, let the system ask.
   *
   * Windows lets no application make itself the default: the best an app can do is open Settings at its
   * own page and then read the answer back from the registry. So the reply distinguishes "already" from
   * "I opened the page" - reporting the second as success is how a setting menu becomes a lie.
   */
  ipcMain.handle('aster:defaultBrowser:status', () => {
    if (process.platform !== 'win32') return { answer: 'unknown' as const, detail: '这个平台还没有实现判定' }
    try {
      // Electron asks the OS directly (measured 0ms on this machine); the old `reg query`
      // subprocess blocked the main event loop for ~0.5s on every settings open.
      return { answer: app.isDefaultProtocolClient('https') ? ('yes' as const) : ('no' as const), detail: '' }
    } catch {
      return { answer: 'unknown' as const, detail: '读不到系统关联' }
    }
  })

  ipcMain.handle('aster:defaultBrowser:open', () => {
    if (process.platform !== 'win32') return { opened: false }
    // The documented scheme: it opens Settings at this app's default-apps page. It cannot select the
    // app, and pretending otherwise would be the same lie as a fake success above.
    void shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${encodeURIComponent(app.getName())}`)
    return { opened: true }
  })

  ipcMain.handle('aster:adblock:state', () => adblockState())
  ipcMain.handle('aster:adblock:setEnabled', (_event, enabled: boolean) => {
    const next = adblock?.setEnabled(enabled === true) ?? null
    if (next === null) return adblockState()
    // Existing pages keep the decision they loaded with, so the change shows up on the next load; the
    // count starts from zero because "blocked in this run" is the honest reading of a counter reset.
    blockedCounts.clear()
    syncSubscriptions()
    return adblockState()
  })
  ipcMain.handle('aster:adblock:addRule', (_event, rule: string) => {
    adblock?.addRule(rule)
    return adblockState()
  })
  ipcMain.handle('aster:adblock:removeRule', (_event, rule: string) => {
    adblock?.removeRule(rule)
    return adblockState()
  })
  ipcMain.handle('aster:adblock:setSiteAllowed', (_event, site: string, allowed: boolean) => {
    adblock?.setSiteAllowed(site, allowed)
    return adblockState()
  })
  ipcMain.handle('aster:adblock:setList', (_event, id: string, enabled: boolean) => {
    if (subscriptions !== null) {
      const enabledLists = subscriptions.enabled().filter((entry) => entry !== id)
      if (enabled === true) enabledLists.push(id)
      subscriptions.setEnabled(enabledLists)
    }
    return adblockState()
  })
  ipcMain.handle('aster:adblock:refreshLists', async () => {
    // Zero age: a click on "refresh" is a request for the network, not a lookup of the cache.
    await subscriptions?.refresh(0)
    return adblockState()
  })

  ipcMain.handle('aster:app:version', () => app.getVersion())

  ipcMain.handle('aster:update:check', async (_event, feedUrl: unknown, current: unknown) => {
    const url = typeof feedUrl === 'string' ? feedUrl.trim() : ''
    const version = typeof current === 'string' && current.trim() !== '' ? current.trim() : app.getVersion()
    let parsed: URL | null = null
    try {
      parsed = new URL(url)
    } catch {
      parsed = null
    }
    if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return { ok: false, reason: '更新地址必须是 http(s)' }
    }
    try {
      const response = await net.fetch(parsed.toString(), { headers: { accept: 'application/json' } })
      if (!response.ok) return { ok: false, reason: `更新源返回 ${response.status}` }
      const verdict = verdictFor(version, await response.json())
      return { ok: true, current: version, text: describeVerdict(version, verdict), verdict }
    } catch (error) {
      // Offline is the common case, and it is not an error the person needs to fix.
      return { ok: false, reason: `连不上更新源：${(error as Error).message}` }
    }
  })

  ipcMain.handle('aster:keybindings:get', () => {
    const table = ACTIONS.filter((action) => action.accelerator !== null).map((action) => ({
      id: action.id,
      label: action.label,
      accelerator: action.accelerator,
      override: keyOverrides[action.id] === undefined ? null : keyOverrides[action.id]
    }))
    return { table, collisions: collisions(keyOverrides) }
  })

  ipcMain.handle('aster:keybindings:save', (_event, raw: unknown) => {
    const { overrides, problems } = sanitizeOverrides(raw)
    const problem = overrideProblem(overrides)
    if (problem !== null) return { saved: false, reason: problem, problems }
    keyOverrides = overrides
    writeFileSync(join(app.getPath('userData'), 'keybindings.json'), JSON.stringify(overrides, null, 2), 'utf8')
    // Re-register on every live window: the new key works now, not after a restart. A window's page
    // views must be handed the new binder, or a page that was clicked keeps the old table.
    for (const entry of windows.all()) {
      const context = entry.value
      if (context.kind === 'little') continue
      context.shortcuts?.dispose()
      context.shortcuts = registerShortcuts(context.win, ACTIONS, keyOverrides)
      context.browser.setShortcutBinder(context.shortcuts)
    }
    return { saved: true, problems }
  })

  ipcMain.handle('aster:page:translatePage', (event, id?: number) => browserFor(event)?.translatePage(id) ?? false)
  ipcMain.handle('aster:page:translateOriginal', (event, id?: number) => browserFor(event)?.showOriginal(id) ?? false)
  ipcMain.handle('aster:page:translateSite', (event, id?: number) => browserFor(event)?.toggleSiteTranslation(id) ?? false)

  ipcMain.handle('aster:page:reader', (event, id?: number) => browserFor(event)?.openReader(id) ?? false)

  /**
   * Find in the page, through Chromium's own finder.
   *
   * The count is not this app's arithmetic: `findInPage` returns a request id and reports the match
   * through a `found-in-page` event, per webContents. So the listener is attached to the page that is
   * showing right now, and the answer is forwarded to the window as `aster:find:result`.
   *
   * The listener is removed before the next search, because one left attached to a page that has since
   * navigated reports matches for a page nobody is looking at.
   */
  ipcMain.handle('aster:find:start', (event, text: unknown, options: unknown) => {
    const manager = browserFor(event)
    const query = typeof text === 'string' ? text : ''
    const wc = manager?.activeWebContents() ?? null
    if (wc === null) return { started: false, reason: '没有在显示的页面' }
    if (query === '') {
      wc.stopFindInPage('clearSelection')
      return { started: false, reason: '' }
    }
    const forward = (options as { forward?: boolean } | null)?.forward !== false
    const findNext = (options as { findNext?: boolean } | null)?.findNext === true
    const context = contextOfEvent(event)

    const listener = (_eventInner: Electron.Event, result: Electron.FoundInPageResult): void => {
      if (context === null || context.win.isDestroyed()) return
      context.win.webContents.send('aster:find:result', {
        current: result.activeMatchOrdinal,
        total: result.matches
      })
    }
    wc.removeAllListeners('found-in-page')
    wc.on('found-in-page', listener)
    // `findNext` with a text means "continue this search", which is what Enter does; without it the
    // search starts over, which is what typing another character means.
    wc.findInPage(query, { forward, findNext })
    return { started: true, reason: '' }
  })

  ipcMain.handle('aster:find:stop', (event) => {
    const manager = browserFor(event)
    const wc = manager?.activeWebContents() ?? null
    if (wc === null) return false
    wc.removeAllListeners('found-in-page')
    // keepSelection: closing the bar leaves the found text selected, the way every browser does.
    manager?.stopFindInPage('keepSelection')
    return true
  })

  // Ctrl+Shift+N opens a private *window*. The tab-level private flag still exists for the manager's
  // own tests and for a private window's tabs; the action's channel answers null because no tab was
  // created in the caller's window.
  ipcMain.handle('aster:tabs:newPrivate', () => {
    openPrivateWindow()
    return null
  })

  ipcMain.handle('aster:tabs:setMuted', (event, id: number, muted: boolean) => browserFor(event)?.setMuted(id, muted) ?? null)

  ipcMain.handle('aster:data:counts', async () => {
    const session = profileSessionFor(activeProfileId())
    const historyStore = currentStores().history
    let cookies = 0
    try {
      cookies = (await session.cookies.get({})).length
    } catch {
      cookies = 0
    }
    let cache = 0
    try {
      cache = megabytes(await session.getCacheSize())
    } catch {
      cache = 0
    }
    return {
      history: historyStore.count(),
      activity: activity?.list(MAX_ACTIVITY_ENTRIES).length ?? 0,
      cookies,
      cache
    }
  })

  ipcMain.handle('aster:data:clear', async (_event, input: unknown) => {
    const { kinds, unknown } = sanitizeSelection(input)
    const done: string[] = []
    const profileId = activeProfileId()
    const session = profileSessionFor(profileId)
    const historyStore = storesFor(profileId).history

    for (const kind of kinds) {
      if (kind === 'history') {
        historyStore.clear()
        done.push(kind)
        continue
      }
      if (kind === 'activity') {
        activity?.clear()
        activityRuntime?.clear()
        done.push(kind)
        continue
      }
      if (kind === 'cookies') {
        // Storage data, not the whole profile: the profile also holds the adblock state and the
        // settings, which nobody asked to lose.'
        await session.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers'] })
        done.push(kind)
        continue
      }
      await session.clearCache()
      done.push(kind)
    }

    return { cleared: done, unknown }
  })

  ipcMain.handle('aster:data:undoClear', (_event, kind: unknown) => {
    if (kind === 'downloads') {
      if (clearedDownloads.current.length === 0) return false
      const restored = downloads?.restore(clearedDownloads.current) ?? 0
      if (restored === 0) {
        // The snapshot survives so the toast's retry can work; it still expires with the toast.
        clearedDownloads.rearm()
        return false
      }
      clearedDownloads.drop()
      reloadInternalPage('aster://downloads')
      return true
    }
    if (kind === 'activity') {
      if (clearedActivity.current.length === 0) return false
      const restored = activity?.restore(clearedActivity.current) ?? 0
      if (restored === 0) {
        clearedActivity.rearm()
        return false
      }
      clearedActivity.drop()
      reloadInternalPage('aster://activity')
      return true
    }
    return false
  })

  ipcMain.handle('aster:bookmarks:list', () => currentStores().bookmarks.list())
  ipcMain.handle('aster:bookmarks:query', (_event, text: string) => currentStores().bookmarks.query(text))
  ipcMain.handle('aster:bookmarks:add', (_event, url: string, title: string) => {
    const saved = mutateBookmarks(activeProfileId(), (store) => store.add(url, title))
    // The shell owns the feedback: a mini bar under the address bar, which does not leave the
    // window. The OS notification this used to fire interrupted whatever the person was doing and
    // was invisible when the window was focused.
    if (saved !== null) {
      broadcast({ type: 'ux', notice: { kind: 'bookmark-added', url: saved.url, title: saved.title, addedAt: saved.addedAt } })
    }
    return saved
  })
  ipcMain.handle('aster:bookmarks:restore', (_event, bookmark: unknown, index: unknown) =>
    mutateBookmarks(activeProfileId(), (store) =>
      store.restore(bookmark as Parameters<BookmarkStore['restore']>[0], Number(index))
    )
  )
  ipcMain.handle('aster:bookmarks:remove', (_event, url: string) =>
    mutateBookmarks(activeProfileId(), (store) => store.remove(url))
  )
  ipcMain.handle('aster:bookmarks:open', (event) => browserFor(event)?.createTab({ url: 'aster://bookmarks' }) ?? null)

  // Extensions: one state shape for every call, so the surface never reads a list from one moment and
  // an error from another. A mutation returns the state it produced, not void.
  ipcMain.handle('aster:extensions:state', () => extensionState())
  // What the toolbar strip needs: the tab the buttons act on (a webContents id, which is what the
  // library's <browser-action> element expects) and the pinned extensions in pin order.
  ipcMain.handle('aster:extensions:toolbar', (event) => {
    // Extensions are not visible in a private or Little window: the buttons would act on the primary
    // window's tab, which is a control for a page the person is not looking at.
    const context = contextOfEvent(event)
    if (context !== null && context.kind !== 'regular') {
      return { tabId: -1, pinned: [], partition: null }
    }
    const active = browser?.activeTab() ?? null
    const contents = active === null ? null : browser?.webContentsOf(active.id) ?? null
    return {
      tabId: contents === null || contents.isDestroyed() ? -1 : contents.id,
      // Only extensions with a toolbar action have a button. Chrome shows nothing for one without an
      // `action`/`browser_action`; drawing an empty square would be a control that does not exist.
      pinned: (extensions?.list() ?? [])
        .filter((entry) => entry.pinned && entry.enabled)
        .filter((entry) => {
          const manifest = pageSession().extensions.getExtension(entry.id)?.manifest
          return (
            manifest !== undefined &&
            (manifest.action !== undefined ||
              manifest.browser_action !== undefined ||
              manifest.page_action !== undefined)
          )
        })
        .map((entry) => entry.id),
      // Split layout: the shell's session holds no extension state, so the buttons must name the
      // partition the pages live in or their crx:// icons and clicks resolve to nothing.
      partition: pageSession() === electronSession.defaultSession ? null : webSessionPartition
    }
  })
  ipcMain.handle('aster:extensions:setEnabled', async (_event, id: string, enabled: boolean) => {
    try {
      await extensions?.setEnabled(id, enabled)
    } catch (error) {
      reportExtensionResult({
        code: 'failed',
        detail: error instanceof MissingFilesError ? error.message : error instanceof Error ? error.message : String(error)
      })
    }
    return extensionState()
  })
  ipcMain.handle('aster:extensions:setPinned', (_event, id: string, pinned: boolean) => {
    extensions?.setPinned(id, pinned)
    return extensionState()
  })
  ipcMain.handle('aster:extensions:remove', async (_event, id: string) => {
    try {
      await extensions?.uninstall(id)
    } catch (error) {
      reportExtensionResult({
        code: 'failed',
        detail: error instanceof Error ? error.message : String(error)
      })
    }
    return extensionState()
  })
  ipcMain.handle('aster:extensions:loadUnpacked', () =>
    extensionInstallTarget(async (target) => {
      const folder = await pickFolder(target)
      return folder === null ? { code: 'cancelled' } : loadUnpackedFolder(target, folder)
    })
  )
  ipcMain.handle('aster:extensions:installFile', () =>
    extensionInstallTarget(async (target) => {
      const file = await pickPackage(target)
      return file === null ? { code: 'cancelled' } : installPackageFile(target, file)
    })
  )
  ipcMain.handle('aster:extensions:reload', (_event, id: string) =>
    extensionInstallTarget((target) => reloadUnpacked(target, id))
  )
  ipcMain.handle('aster:extensions:openOptions', (event, id: string) => {
    const url = extensions?.optionsUrl(id) ?? null
    if (url === null) return null
    return browserFor(event)?.createTab({ url, active: true }) ?? null
  })
  ipcMain.handle('aster:extensions:answerPrompt', (_event, id: string, allowed: boolean) => {
    settleExtensionPrompt(id, allowed)
    return extensionState()
  })
  /**
   * Install a folder whose path was chosen by something other than the native dialog.
   *
   * A test hook, off unless ASTER_TEST_HOOKS=1, and it goes through the same prompt and the same load
   * path as the dialog: a hook that skipped the prompt would verify a flow the product does not have.
   */
  ipcMain.handle('aster:extensions:testLoadFolder', (_event, folder: string) => {
    if (process.env.ASTER_TEST_HOOKS !== '1') throw new Error('test hooks are off')
    return extensionInstallTarget((target) => loadUnpackedFolder(target, folder))
  })
  ipcMain.handle('aster:zoom:step', (event, direction: 1 | -1) => {
    const manager = browserFor(event)
    if (zoomStore === null || manager === null) return 1
    manager.setZoomStore(zoomStore)
    return manager.stepZoom(direction)
  })
  ipcMain.handle('aster:zoom:reset', (event) => {
    const manager = browserFor(event)
    if (zoomStore === null || manager === null) return 1
    manager.setZoomStore(zoomStore)
    return manager.resetZoom()
  })
  // The sidebar toolbar's pins: a file of its own, like zoom levels, so a settings write cannot
  // overwrite layout (and the reverse). Each call returns the list that is now on disk - the bar
  // draws that, not what it asked for, so a rejected id never appears and then disappears.
  ipcMain.handle('aster:toolbar:list', () => toolbarStore?.list() ?? [])
  ipcMain.handle('aster:toolbar:pin', (_event, id: string) => toolbarStore?.pin(id) ?? [])
  ipcMain.handle('aster:toolbar:unpin', (_event, id: string) => toolbarStore?.unpin(id) ?? [])
  ipcMain.handle('aster:toolbar:reorder', (_event, ids: string[]) => toolbarStore?.reorder(ids) ?? [])
  ipcMain.handle('aster:settings:read', () => settings?.getAppearance() ?? null)
  ipcMain.handle('aster:settings:write', (_event, patch: Partial<AppearanceSettings>) => settings?.setAppearance(patch) ?? null)
  ipcMain.handle('aster:settings:saveProvider', (_event, provider: ProviderConfig) => {
    settings?.setProvider(provider)
    void agent?.configure(provider).catch(() => undefined)
    return settings?.publicPath()
  })
  ipcMain.handle('aster:settings:agentModels', (_event, patch: Partial<AgentModelsSettings>) => {
    const kept = settings?.setAgentModels(patch) ?? null
    // The agent process holds the choices, so a save must reach it now rather than on the next
    // provider change - the next skill save is exactly the turn the choice was made for.
    if (kept !== null && settings) void agent?.configure(settings.get().provider).catch(() => undefined)
    // A block may have failed because no model was set up; a choice is the moment to try again.
    activityRuntime?.modelsChanged()
    return kept
  })
  ipcMain.handle('aster:settings:siteLearning', (_event, on: boolean) => {
    const kept = settings?.setSiteLearning(on === true) ?? false
    // The agent process decides after a run, so the switch has to reach it before the next one ends.
    if (settings) void agent?.configure(settings.get().provider).catch(() => undefined)
    return kept
  })

  ipcMain.handle('aster:scheduled:list', () => scheduled?.list() ?? [])
  ipcMain.handle('aster:scheduled:add', (_event, request: { spec: unknown }) =>
    scheduled?.add(request?.spec) ?? null
  )
  ipcMain.handle('aster:scheduled:remove', (_event, id: string) => scheduled?.remove(id) ?? false)
  ipcMain.handle('aster:scheduled:set', (_event, request: { id: string; enabled: boolean }) =>
    scheduled?.setEnabled(request?.id, request?.enabled) ?? false
  )
  ipcMain.handle('aster:history:list', (_event, options: { query?: string; limit?: number } = {}) => {
    // The display merge, not the store's stream: imported visits were appended to their own file and the store
    // never reads it. `suggest` below stays on the raw store - see the note on `historyListRows`.
    return historyListRows(options).rows
  })
  // A separate channel from `list`, because the two questions are different: the history page shows the
  // stream (one line per visit, in order), and the address bar shows one row per url ranked by how often
  // and how recently it was visited. Folding the stream in the page would hide repeat visits, and ranking
  // in the address bar without folding puts the same site on ten lines.
  /**
   * Watch the current page do its own search and remember what it saw.
   *
   * The page-side reading is `SEARCH_PROBE_SCRIPT` (browser-manager owns the webContents); the deciding is
   * `learnSearchTemplate`, which is tested without a browser. Nothing is stored unless a template comes
   * back: an empty answer means "this page has no discoverable search", and writing that down would make
   * the settings page show rows that cannot search.
   */
  ipcMain.handle('aster:site-search:probe', async (event, tabId?: number) => {
    const manager = tabId === undefined ? browserFor(event) : managerOfTab(tabId)
    const read = await manager?.probeSearch(tabId)
    if (!read) return { ok: false as const, reason: '这个页面读不到（可能已经关闭，或不是 http 页面）' }
    const template = learnSearchTemplate(sanitizeProbe(read.probe), read.url)
    if (template === null) return { ok: false as const, reason: '这个页面没有可学的搜索框' }
    const stored = siteSearch?.remember(read.url, { ...template, learnedAt: new Date().toISOString() })
    if (stored === undefined) return { ok: false as const, reason: '搜索模板没能存下来' }
    if (!stored.ok) return { ok: false as const, reason: stored.invalid }
    return { ok: true as const, host: stored.host, template }
  })
  ipcMain.handle('aster:site-search:list', () => siteSearch?.all() ?? [])
  ipcMain.handle('aster:site-search:forget', (_event, host: string) => siteSearch?.forget(host) ?? false)

  ipcMain.handle('aster:history:suggest', (_event, options: { query?: string; limit?: number } = {}) => {
    return currentStores().history.suggest(options)
  })
  const skillRows = () =>
    (skills?.list() ?? []).map((row) => {
      let content = ''
      try {
        content = skills?.read(row.name) ?? ''
      } catch {
        content = ''
      }
      const parsed = parseSkillFile(content)
      return {
        ...row,
        description: parsed.meta.description ?? '',
        version: parsed.meta.version ?? '',
        sites: parsed.meta.sites,
        inputs: parsed.meta.inputs,
        ...(parsed.meta.icon === undefined ? {} : { icon: parsed.meta.icon })
      }
    })
  ipcMain.handle('aster:skills:list', () => skillRows())
  ipcMain.handle('aster:skills:read', (_event, name: string) => skills?.read(name) ?? '')
  // One place that follows the session into the windows: page capture is on exactly while a recording is open.
  const applyRecordCapture = (on: boolean): void => {
    for (const manager of recordingWindows) manager.setRecordingCapture(on)
  }
  ipcMain.handle('aster:skill:record', (_event, request: { op: 'start' | 'stop' | 'cancel' | 'state' }) => {
    const state = recorder?.handle(request?.op) ?? { recording: false, steps: [] }
    applyRecordCapture(state.recording)
    return state
  })
  // The menu's and palette's one row: recording if it is not, stopping it if it is. A `start` that
  // resets a recording already open would silently throw away the steps the person just took.
  ipcMain.handle('aster:skills:record', (event) => {
    // A private window does not record: its pages never get the capture script and its visits are never reported,
    // so a recording started there would open, capture nothing, and hand back an empty skill as if the person had
    // done nothing. Kaze refuses to start in a private window for the same reason.
    const context = contextOfEvent(event)
    if (context !== null && context.kind !== 'regular') return recorder?.handle('state') ?? { recording: false, steps: [] }
    const recording = recorder?.handle('state').recording === true
    const state = recorder?.handle(recording ? 'stop' : 'start') ?? { recording: false, steps: [] }
    // Page capture follows the recording: on when it opens, off when it closes. The manager keeps the flag,
    // because it is the one that can reach a page's isolated world and knows which tabs are private.
    applyRecordCapture(state.recording)
    return state
  })
  ipcMain.handle('aster:skills:save', (_event, input: { name: string; content: string }) => {
    // A recording whose steps never reached its renderer can still be handed to this door - the panel is one
    // caller, not the only one. A file with a replay block and no steps reads as a working skill that does
    // nothing when run, so it is refused here rather than discovered later; a hand-written skill has no replay
    // block and is saved exactly as written. The refusal is logged, because "the save did nothing" is the one
    // outcome nobody can debug from the interface.
    const steps = recordedStepCount(input.content)
    if (steps === 0) {
      console.warn(`[skills] refused to save "${input.name}": the recording has no steps`)
      return null
    }
    return skills?.save(input.name, input.content)
  })
  ipcMain.handle('aster:skills:delete', async (_event, name: string) => {
    // Stop first, then delete: a run still reading the file would report an ENOENT to somebody who has
    // just said they do not want it. The stop has its own 2s ceiling, so this cannot wedge the button.
    await agent?.stopSkillRuns(name).catch(() => undefined)
    return skills?.remove(name) ?? false
  })
  // One recorded action from a page. The relay cannot know whether a recording is open - that is this
  // process's answer - and `push` refuses a step whose shape the recorder does not accept, so a page that
  // reports something odd costs one refused step rather than a crashed recording.
  ipcMain.on(RECORD_STEP_CHANNEL, (_event, step: unknown) => {
    if (typeof step !== 'object' || step === null) return
    recorder?.push(step as Parameters<SkillRecorderSession['push']>[0])
  })
  // What the agent learned about sites: the learned rows are site skills, and the number of runs that
  // taught each is the counter beside the folder (`.site-learning.json`, written by the learning pass).
  ipcMain.handle('aster:skills:lessons', () => {
    const store = skills
    if (store === null) return []
    const spendFile = join(app.getPath('userData'), 'skills', '.site-learning.json')
    const spend = readJsonFile<{ runs: Record<string, number> }>(
      spendFile,
      (raw) => {
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { runs: {} }
        const source = 'runs' in raw ? raw.runs : undefined
        const runs: Record<string, number> = {}
        if (source !== null && typeof source === 'object' && !Array.isArray(source)) {
          for (const [host, count] of Object.entries(source as Record<string, unknown>)) {
            if (typeof count === 'number' && Number.isFinite(count) && count > 0) runs[host] = count
          }
        }
        return { runs }
      },
      { runs: {} }
    ).value
    return siteLessons(
      skillRows().map((row) => ({
        name: row.name,
        file: row.file,
        updatedAt: row.updatedAt,
        description: row.description,
        sites: row.sites
      })),
      spend.runs
    )
  })
  // The folder is the skills page's own: newest written first is its list, and a person may want to
  // put a file there by hand. Electron returns the failure as a string, empty when it opened.
  ipcMain.handle('aster:skills:reveal', () => shell.openPath(join(app.getPath('userData'), 'skills')))
  // An offer with no conversation to hang a card on: the background writer reads the evidence, and a
  // saved skill spends the offer in the same step.
  ipcMain.handle('aster:skills:offer', async (_event, input: SkillOfferRequest) => {
    if (agent === null) throw new Error('The agent is not running.')
    const schedule = sanitizeSkillSchedule(input?.schedule)
    const offered = await agent.offerSkill({
      text: String(input?.text ?? ''),
      ...(typeof input?.site === 'string' && input.site !== '' ? { site: input.site } : {}),
      count: typeof input?.count === 'number' && Number.isFinite(input.count) ? input.count : 1,
      chats: Array.isArray(input?.chats) ? input.chats.filter((id): id is string => typeof id === 'string').slice(0, 3) : [],
      ...(schedule === undefined ? {} : { schedule })
    })
    const view =
      offered.outcome === 'saved' && suggestions !== null
        ? suggestions.accept(input.offerId, offered.name)
        : suggestions?.view() ?? { offers: [], pending: 0, learnedAt: 0, declined: 0 }
    return { ...offered, view }
  })

  // ── The market ──────────────────────────────────────────────────────────────────────────────
  const marketUrl = (): string => settings?.getSkillsSettings().skillsMarketUrl ?? ''
  const marketView = (): MarketView =>
    market?.view(marketUrl()) ?? { enabled: false, url: '', fetchedAt: null, error: null, entries: [], problems: [] }
  ipcMain.handle('aster:skills:market', () => marketView())
  ipcMain.handle('aster:skills:marketRefresh', async () => {
    if (market === null) return marketView()
    await market.refresh(marketUrl())
    market.autoUpdate(marketUrl())
    const view = market.view(marketUrl())
    broadcast({ type: 'market', view })
    return view
  })
  ipcMain.handle('aster:skills:marketAdd', (_event, id: string) => {
    const result = market?.add(id) ?? { ok: false, state: 'missing', reason: '市场还没准备好' }
    const view = marketView()
    broadcast({ type: 'market', view })
    return { result, view }
  })
  ipcMain.handle('aster:skills:marketUpdate', (_event, id: string, force: boolean) => {
    const result = market?.update(id, force === true) ?? { ok: false, state: 'missing', reason: '市场还没准备好' }
    const view = marketView()
    broadcast({ type: 'market', view })
    return { result, view }
  })

  // ── Suggestions and skills written from a conversation ─────────────────────────────────────
  // Asking re-reads the evidence: a panel opened after a reply must see that reply, and the pass is
  // cheap (a few chat files) next to the mistake of showing yesterday's offers.
  ipcMain.handle('aster:skills:suggestions', async () =>
    suggestions === null ? { offers: [], pending: 0, learnedAt: 0, declined: 0 } : suggestions.learn()
  )
  ipcMain.handle('aster:skills:suggestionDismiss', (_event, id: string) => suggestions?.dismiss(id) ?? null)
  ipcMain.handle('aster:skills:suggestionOffered', (_event, id: string) => suggestions?.markOffered(id) ?? null)
  ipcMain.handle('aster:skills:saveFromChat', async (_event, input: { offerId?: string; chatId: string; schedule?: unknown }) => {
    const state = await agent?.writeSkill(input.chatId, sanitizeSkillSchedule(input.schedule))
    // Only a save that is the last thing in the transcript spends the offer: a writer that asked its
    // one question must leave the offer in place, and an older card must not be mistaken for it.
    const last = state?.messages.at(-1)
    if (last?.kind === 'skill-saved' && input.offerId !== undefined) {
      const result = last.result as { name?: unknown } | undefined
      if (typeof result?.name === 'string') suggestions?.accept(input.offerId, result.name)
    }
    return state
  })
  ipcMain.handle('aster:skills:answer', (_event, input: { messageId: string; answer: string }) =>
    agent?.answerSkill(input.messageId, input.answer)
  )
  ipcMain.handle('aster:skills:edit', (_event, input: { messageId: string; content: string }) =>
    agent?.editSkill(input.messageId, input.content)
  )
  ipcMain.handle('aster:skills:undo', (_event, messageId: string) => agent?.undoSkill(messageId))

  // ── The two settings this batch adds ────────────────────────────────────────────────────────
  ipcMain.handle('aster:settings:skills', () => settings?.getSkillsSettings() ?? { skillsMarketUrl: '', hiddenSelectionSites: [] })
  ipcMain.handle('aster:settings:skillsWrite', (_event, patch: { skillsMarketUrl?: string; hiddenSelectionSites?: string[] }) => {
      const previous = settings?.getSkillsSettings().skillsMarketUrl ?? ''
      const saved = settings?.setSkillsSettings(patch) ?? { skillsMarketUrl: '', hiddenSelectionSites: [] }
      broadcast({ type: 'settings', settings: settings?.publicPath() })
      if (saved.skillsMarketUrl !== '' && saved.skillsMarketUrl !== previous) {
        void market?.refresh(saved.skillsMarketUrl).then((view) => {
          market?.autoUpdate(saved.skillsMarketUrl)
          broadcast({ type: 'market', view })
        })
      }
      return saved
  })

  // ── Web search ─────────────────────────────────────────────────────────────────────────────
  // The key lives in main and never crosses IPC back to the renderer: the surface only learns
  // whether one is stored. Every change reconfigures the agent, because the tool's presence in the
  // function table is exactly whether the chosen service has a key.
  const searchChanged = async (): Promise<void> => {
    if (settings !== null) await agent?.configure(settings.get().provider).catch(() => undefined)
  }
  const asProvider = (value: unknown): SearchProviderId => {
    if (!isSearchProvider(value)) throw new Error(`No search provider ${String(value)}.`)
    return value
  }
  ipcMain.handle('aster:search:state', () => search?.state() ?? null)
  ipcMain.handle('aster:search:setProvider', async (_event, provider: unknown) => {
    if (search === null) return null
    const state = search.setProvider(asProvider(provider))
    await searchChanged()
    return state
  })
  ipcMain.handle('aster:search:connect', async (_event, input: { provider?: unknown; key?: unknown }) => {
    if (search === null) return null
    const state = search.connect(asProvider(input?.provider), typeof input?.key === 'string' ? input.key : '')
    await searchChanged()
    return state
  })
  ipcMain.handle('aster:search:disconnect', async (_event, provider: unknown) => {
    if (search === null) return null
    const state = search.disconnect(asProvider(provider))
    await searchChanged()
    return state
  })

  // ── Remote access ───────────────────────────────────────────────────────────────────────────
  // The only way it is turned on, its Profile chosen, its key changed or its link retried. Every
  // handler answers null before bootstrap has made the instance, which the surface reports as
  // "not ready" rather than guessing a state.
  ipcMain.handle('aster:remote:state', (): RemoteState | null => remote?.state() ?? null)
  ipcMain.handle('aster:remote:token', (): string | null => remote?.token() ?? null)
  ipcMain.handle('aster:remote:turnOn', async (_event, profileId: unknown): Promise<RemoteState | null> =>
    remote === null ? null : remote.turnOn(String(profileId ?? ''))
  )
  ipcMain.handle('aster:remote:turnOff', async (): Promise<RemoteState | null> =>
    remote === null ? null : remote.turnOff()
  )
  ipcMain.handle('aster:remote:setProfile', async (_event, profileId: unknown): Promise<RemoteState | null> =>
    remote === null ? null : remote.setProfile(String(profileId ?? ''))
  )
  ipcMain.handle('aster:remote:rotateKey', async (): Promise<RemoteState | null> =>
    remote === null ? null : remote.rotateKey()
  )
  ipcMain.handle('aster:remote:disconnectAll', async (): Promise<RemoteState | null> =>
    remote === null ? null : remote.disconnectAll()
  )
  ipcMain.handle('aster:remote:setTunnel', async (_event, patch: { tunnel?: unknown; hostname?: unknown; token?: unknown } | undefined): Promise<RemoteState | null> =>
    remote === null ? null : remote.setTunnel(patch ?? {})
  )
  ipcMain.handle('aster:remote:setAutoOff', (_event, hours: unknown): RemoteState | null =>
    remote?.setAutoOff(hours) ?? null
  )
  ipcMain.handle('aster:remote:retry', async (): Promise<RemoteState | null> =>
    remote === null ? null : remote.retry()
  )
}

// Windows toasts are attributed by this id; without it the agent's notifications are either
// anonymous or dropped. The value is electron-builder's `appId`, the identity the installer registers.
if (process.platform === 'win32') app.setAppUserModelId('dev.aster.browser')

app.whenReady().then(() => {
  if (!gotSingleInstance) {
    // Nothing in this process is needed: the arguments were delivered by the lock request itself, and
    // every service below belongs to the instance that owns the lock. Exiting here bounds the life of a
    // second launch to the ready event instead of leaving it to whatever keeps the app alive.
    app.exit(0)
    return
  }
  void bootstrap()
})

app.on('second-instance', (_event, argv, workingDirectory) => {
  // Windows and Linux hand the second launch its link or file as arguments. Opening them is the whole
  // point of the event; focusing a window is only the answer when there is nothing to open.
  const targets = launchTargets(
    appArguments(argv, process.defaultApp === true),
    workingDirectory,
    isOpenableFile
  )
  for (const url of targets) openFromSystem(url)
  if (targets.length > 0) return
  const front = windows.mostRecentRegular()?.value
  if (front === undefined) {
    if (windows.all().length === 0) void bootstrap()
    return
  }
  if (front.win.isMinimized()) front.win.restore()
  front.win.focus()
})

app.on('will-quit', () => {
  // Without this the -wal and -shm files stay behind: no data is lost (the next open recovers them), but a user
  // or a cleanup script sees two files that look like leftovers.
  activityRuntime?.stop()
  activity?.close()
  // One agent for the process: a private or Little window closing must not end a running conversation,
  // so the process ends it here instead of in a window's close handler.
  agent?.close()
  // A tunnel and its MCP server must not outlive the window that owns them.
  void remote?.close()
  // yt-dlp children lead process groups of their own; quitting ends them and their folders.
  mediaManager?.stopAll()
  signIns?.dispose()
  // An import worker left running would outlive the windows it was reading for.
  stopImportWorker()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (windows.all().length === 0) void bootstrap()
})
