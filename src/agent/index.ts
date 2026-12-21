import { readFile, rm } from 'node:fs/promises'
import { skillDirectory } from '../main/skill-path'
import type { AgentModelsSettings, AgentState, ChatSummary, EngineModelMap, PromptRequest, ProviderConfig } from '../shared/types'
import type { AgentConfiguration, AgentToMain, MainToAgent } from '../shared/agent-protocol'
import type { EngineModelInfo, EngineSelection } from '../shared/engines'
import {
  DEFAULT_ENGINE_ID,
  DIRECT_ENGINE,
  PI_ENGINE,
  engineById,
  imageInputProblem,
  modelInfoOf,
  planEngineSwitch,
  resolveStoredSelection
} from '../shared/engines'
import { negotiateEffort } from '../shared/effort'
import { buildSystemPrompt } from './system-prompt'
import { runtimeErrorFields, setRuntimeError } from './runtime-error'
import { provisionalFrom } from './fallback-note'
import { ownerForAgent, ownerForChat } from '../main/tab-owner'
import { providerConfigured } from '../shared/provider-readiness'
import { ChatSessionStore, type PiChatRecord } from './pi/chat-sessions'
import { chatCompatibilityStore, ensureChatRecord } from './pi/chat-files'
import { AsterPiEventMapper } from './pi/events'
import { buildPiTools, piActiveToolNames, type PiToolExecutor } from './pi/tools'
import { createAsterPiSession } from './pi/session'
import { asterThinkingLevel, createAsterModelRuntime } from './pi/runtime'
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type { Model } from '@earendil-works/pi-ai'
import { session } from './session-state'
import { attachChat, beginStopWait, clearRunStopReasonAtRunStart, clearRunStopReasonForConversationSwitch, clearRunStopReasonWhenRemovalStopsNothing, endStopWait, patchChat, patchMessage, runStopReason, setStatus, withExclusive } from './session-owner'
import { describeStop, stopRuntimeError, stopWithin, type PendingWork, type StopOutcome } from './stop-timeout'
import { fetchPage } from './fetch-page'
import { installAgentFetch } from './net'
import { planSkillRemoval, removalStopReason } from './skill-run-removal'
import { webSearch } from './web-search'
import type { SearchConfig } from '../shared/search'
import { createBackgroundTurns } from './background-turn'
import { sanitizeMcpConfig } from './mcp'
import { McpHost } from './mcp-client'
import { createSkillStore } from './skill-store'
import { createSkillProposals } from './skill-proposal'
import { resolveContextBudgetChars } from './context-budget'
import { wireTextFor } from './wire-text'
import {
  buildEngineSet,
  catalogWithModels,
  probePiEngine,
  type CliHost
} from './engine'
import { forgetCliEngines, probeCliEngines, unusableEngines, type CliLaunch } from './cli-detect'
import { forgetChatCliSessions } from './engines/cli'
import type { CliNativeSessionStore } from './engines/contract'
import { forgetDiscoveredModels } from './model-discovery'
import { planSkillUndo } from './skill-undo'
import { createSkillWrite, type SkillSavedCard } from './skill-write'
import { holdPendingSteers, summarizeQueue, takeNextMessage } from './message-queue'
import { safeHost } from './endpoint-label'
import { cancelStreamEmit, emitStreamEvent, emitStreamingDelta, holdQueuedSteers, markSteerDelivered, promptRowInput, queueRunningPrompt, retryLastTurn, withdrawQueuedPrompt, type QueueControlPort } from './pi/turn-controller'
import { sendQueuedNow as runSendQueuedNow, type SendNowHost } from './send-now'
import { learnFromRun, pagesFromRun } from './site-learning'
import { piRuntimeFailure } from './pi/runtime-failure'
import { runSubagents, stopSubagent } from './subagents'
import { engineTools, offeredTools } from './tool-offering'
import { listSkills, readSkill, skillCatalog } from './tools/impl/skills-catalog'
import { HELPER_TOOLS, runDelegate, runSkillReplay, type DelegatePort, type ReplayPort, type ToolContext } from './tools/impl/delegate'
import { type ChatRuntime, type LivePiSession } from './chat-runtime'
import { createRuntimeStore } from './chat-runtime-store'
import { createChatActions } from './chat-actions'
import { createChatPersist } from './chat-persist'
import { createStopMarks } from './chat-stop-marks'
import { createLiveModel } from './pi/live-model'

interface UtilityPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  postMessage(message: unknown): void
}

type ProviderSettings = ProviderConfig


function systemPrompt(catalog: string): string {
  return buildSystemPrompt(catalog, { mcpTools: mcp.toolFunctions(), hasSearch: searchConfig !== null, mcpProblem: session.mcpProblem })
}

let provider: ProviderSettings | null = null
/** The configure in flight, so a prompt arriving during startup waits for the provider instead of failing. */
let configuring: Promise<void> | null = null
let skillsDirectory = ''
/** Real chat storage; `session.chats` is the synchronous facade skill-write.ts still calls. */
let chatStore: ChatSessionStore | null = null
/** Durable CLI-native ids live beside the chat records, never on ChatRuntime or the protocol. */
const nativeCliSessions: CliNativeSessionStore = {
  read: (engineId, conversationId) => chatStore?.nativeSession(conversationId, engineId),
  write: (engineId, conversationId, sessionId) => {
    chatStore?.rememberNativeSession(conversationId, engineId, sessionId)
  },
  forget: (engineId, conversationId) => {
    chatStore?.forgetNativeSession(conversationId, engineId)
  }
}

/** One runtime per conversation, so a reply in one chat cannot touch another. */
const runtimes = new Map<string, ChatRuntime>()
/** The conversation on screen; null until storage is wired. */
let foreground: ChatRuntime | null = null

/**
 * The skill the current turn was started with, or null.
 *
 * A variable rather than a read of the transcript: the transcript is trimmed, summarised and rewritten,
 * and "which skill is this run using" is state, not history (the same mistake as reading a timeout out
 * of an error message). Cleared by the getter when nothing is running, so a stale value cannot leak.
 */
let currentRunSkill: string | null = null

/**
 * The skill the run in progress is using, or null.
 *
 * `starting` counts as running here; `stop()` only accepts `running`. Nothing in the repo writes
 * `status = 'starting'` today, so the two agree in practice - but they are not equivalent by construction.
 * If a run ever does start in `starting`, a Stop would return `nothing-to-stop` while this answered a name,
 * and the delete path would record another `skill-removed-inconsistent` - a code the window readings require
 * to be zero, so it would show up as a defect in the run card rather than as the new status it really is.
 * Fix that by making `stop()` accept `starting`, not by narrowing this.
 */
const runningSkill = (): string | null => (session.status === 'running' || session.status === 'starting' ? currentRunSkill : null)
let rpcId = 0
/** Settings › Agent › Models: what non-conversation jobs run on (empty follows the conversation). */
let agentModels: AgentModelsSettings | null = null
const backgroundTurns = createBackgroundTurns(session, () => ({ provider, models: agentModels }))
/** The skills folder as both readers see it; the getter because `configure` assigns it later. */
const skillStore = createSkillStore(() => skillsDirectory)
/** The offer pipeline: the four-outcome contract, with its turn and its folder passed in. */
const proposals = createSkillProposals({ turns: backgroundTurns, store: skillStore })
/** The write pipeline: one exclusive run, borrowing the entry point's run and publication paths. */
const skillWrite = createSkillWrite({
  endCurrentRun,
  startAbortController: () => {
    const controller = new AbortController()
    if (foreground !== null) foreground.abortController = controller
    return controller.signal
  },
  setEffortAdjusted: (adjusted) => {
    writeEffortAdjusted(foreground ?? foregroundRuntime(), adjusted)
  },
  emitState,
  persistChat: () => persistChat(),
  currentState,
  continueQueue,
  selectForChat: (record) => selectForChat(record as unknown as PiChatRecord),
  store: skillStore,
  turns: backgroundTurns
})
/** The engine new chats start on; `''` means nobody chose, so new chats keep inheriting. */
let defaultEngine = ''
/** The model each engine was last used with; a new chat on the default engine starts from it. */
let lastUsedModels: EngineModelMap = {}
/** Whether a finished run teaches site notes (Settings › Agent › Models; on unless turned off). */
let siteLearning = true
/** The configured search service, or null when Settings has no key for the chosen one. */
let searchConfig: SearchConfig | null = null
let cliHost: CliHost | null = null
/** The tools the CLI turn currently running may execute. Empty outside a turn. */
let cliAllowedTools: readonly string[] = []
/** A discovery answer that arrived during a run; applied when the agent is idle again. */
let engineRefreshPending = false

/** What the last send was negotiated to; shown only as "adjusted", never written back to the chat. */
let effortAdjusted = false
/** Messages waiting behind the running reply, oldest first. */
const mcp = new McpHost()
let mcpConfigPath: string | undefined
const pendingBrowser = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()

const port = (process as typeof process & { parentPort?: UtilityPort }).parentPort
if (!port) throw new Error('Aster agent must run in an Electron utility process.')

port.on('message', (event) => {
  void receive(event.data as MainToAgent)
})

async function receive(message: MainToAgent): Promise<void> {
  if (message.type === 'fetchBridge') {
    installAgentFetch()
    return
  }
  if (message.type === 'browserResult') {
    const entry = pendingBrowser.get(message.id)
    if (!entry) return
    pendingBrowser.delete(message.id)
    if (message.outcome.ok) entry.resolve(message.outcome.result)
    else entry.reject(new Error(message.outcome.error))
    return
  }
  if (message.type !== 'call') return

  try {
    // `tabOwners` is a startup read, not a model job: `configure` creates the chat store before its
    // first await, so this answer does not need to wait for provider probing.
    if (message.method !== 'configure' && message.method !== 'tabOwners') await configuring?.catch(() => undefined)
    let result: unknown
    if (message.method === 'configure') {
      configuring = configure(message.params)
      try {
        await configuring
      } finally {
        configuring = null
      }
      result = { configured: true }
    } else if (message.method === 'note' || message.method === 'prompt') {
      result = message.method === 'note' ? (chatPersist.appendBrowserNote(message.params.note, emitState), { ok: true }) : await beginPrompt(message.params)
    } else if (message.method === 'stop') {
      result = await stop()
    } else if (message.method === 'stopSubagent') {
      stopSubagent(message.params.callId, message.params.index)
      result = true
    } else if (message.method === 'switchEngine') {
      result = await switchEngine(message.params)
    } else if (message.method === 'sendNow') {
      result = await runSendQueuedNow(sendNowHost(), message.params.id)
    } else if (message.method === 'queueRemove') {
      const rt = foreground
      if (rt !== null && await withdrawQueuedPrompt(message.params.id, queuePort(rt))) {
        if (isForeground(rt)) emitState()
      }
      result = currentState()
    } else if (message.method === 'retry') {
      result = await retryTurn()
    } else if (message.method === 'mcpStates') {
      result = { states: mcp.states(), problem: session.mcpProblem }
    } else if (message.method === 'mcpReload') {
      await syncMcp(mcpConfigPath)
      result = { states: mcp.states(), problem: session.mcpProblem }
    } else if (message.method === 'writeSkill') {
      result = await skillWrite.writeFromChat(message.params.chatId, undefined, message.params.schedule)
    } else if (message.method === 'offerSkill') {
      result = await proposals.offerFromRequest(message.params, session.chats)
    } else if (message.method === 'activityInterpret') {
      result = await backgroundTurns.activityInterpret(message.params)
    } else if (message.method === 'organizeTabs') {
      result = await backgroundTurns.organizeTabs(message.params)
    } else if (message.method === 'selectionTurn') {
      result = await backgroundTurns.selectionTurn(message.params)
    } else if (message.method === 'answerSkill') {
      result = await skillWrite.answerQuestion(message.params.messageId, message.params.answer)
    } else if (message.method === 'editSkill') {
      result = await skillWrite.editCard(message.params.messageId, message.params.content)
    } else if (message.method === 'undoSkill') {
      result = await undoSavedSkill(message.params.messageId)
    } else if (message.method === 'stopSkillRuns') {
      result = await stopSkillRuns(message.params.name)
    } else if (message.method === 'state') {
      result = currentState()
    } else if (message.method === 'chats') {
      result = await listChats()
    } else if (message.method === 'refreshEngines') {
      // The one re-ask entry: a person who just installed a CLI must not wait out a cached answer.
      forgetCliEngines()
      session.cliProbeRetries = 0
      await refreshEngines(session.engineGeneration, session.piSupportKnown, { fresh: true })
      result = currentState()
    } else if (message.method === 'tabOwners') {
      // Read the live chat files, not the open chat only: a restored tab may belong to any conversation.
      // Owner vocabulary is defined by ownerForChat/ownerForAgent; this is the live-set side.
      const chats = (await chatStore?.list()) ?? []
      result = [...chats.map((entry) => ownerForChat(entry.id)), ownerForAgent(process.pid)]
    } else if (message.method === 'chatNew') {
      result = await newChat()
    } else if (message.method === 'chatOpen') {
      result = await openChat(message.params.id)
    } else if (message.method === 'chatRename') {
      result = await renameChat(message.params.id, message.params.name)
    } else if (message.method === 'chatDelete') {
      result = await deleteChat(message.params.id)
    } else if (message.method === 'chatBranch') {
      result = await branchChat(message.params)
    } else {
      // `message` is `never` here: every method in the protocol has a branch above. The assertion
      // is only for the runtime sentence - a message from a newer main process still has to name
      // itself in the error instead of crashing on a missing property.
      const unhandled: never = message
      throw new Error(`Unknown agent method: ${String((unhandled as { method?: unknown }).method)}`)
    }
    post({ type: 'result', id: message.id, outcome: { ok: true, result } })
  } catch (error) {
    post({
      type: 'result',
      id: message.id,
      outcome: { ok: false, error: error instanceof Error ? error.message : String(error) }
    })
  }
}
const runtimeStore = createRuntimeStore({
  session,
  runtimes,
  foreground: () => foreground,
  setForeground: (rt) => {
    foreground = rt
  },
  setEffortAdjusted: (adjusted) => {
    effortAdjusted = adjusted
  },
  setCurrentRunSkill: (skill) => {
    currentRunSkill = skill
  }
})
const {
  isForeground,
  runtimeFor,
  foregroundRuntime,
  writeStatus,
  writeQueue,
  writeRuntimeError,
  writeRuntimeFailure,
  writeEffortAdjusted,
  writeCurrentRunSkill,
  writeAbortController,
  adoptRuntime,
  patchRuntimeChat,
  disposeLive,
  disposeAllRuntimes,
  setOpenChat
} = runtimeStore

const { markStopReason, markStopped } = createStopMarks(isForeground, foregroundRuntime)

const chatPersist = createChatPersist({
  foreground: () => foreground,
  foregroundRuntime,
  isForeground,
  shell: () => session,
  patchRuntimeChat
})
const { persistChat, persistRuntimeChat } = chatPersist

const chatActions = createChatActions({
  store: () => chatStore,
  shell: () => session,
  ensureChat,
  persistChat,
  storedPair,
  defaultEngine: () => defaultEngine,
  lastUsedModels: () => lastUsedModels,
  engineCatalog: () => session.engineCatalog,
  selectForChat,
  resetConversationScopedState,
  setIdle: (why) => {
    setStatus('idle', why)
    if (foreground !== null) foreground.status = 'idle'
  },
  runtimeFor,
  runtimeOf: (id) => runtimes.get(id),
  deleteRuntime: (id) => {
    runtimes.delete(id)
  },
  foreground: () => foreground,
  adoptRuntime,
  setOpenChat,
  patchRuntimeChat,
  patchForegroundChat: (patch) => {
    if (foreground !== null) patchRuntimeChat(foreground, patch)
    else patchChat(patch)
  },
  endRun,
  abortActiveRun,
  writeStatus,
  markStopped,
  disposeLive,
  forgetCliSessions: (id) => {
    chatStore?.forgetChatNativeSessions(id)
    forgetChatCliSessions(session.engines.keys(), id, nativeCliSessions)
  },
  emitState,
  currentState
})
const { newChat, openChat, renameChat, deleteChat, branchChat } = chatActions

/** The engine+model a chat record remembers; an empty engine means it never chose. */
function storedPair(record: PiChatRecord): Partial<EngineSelection> {
  return {
    engineId: record.engineId ?? '',
    model: record.model ?? provider?.model ?? '',
    ...(record.effort ? { effort: record.effort } : {})
  }
}

/** Persist an engine+model onto the open chat. Only ever called with a pair that is real. */
function rememberSelection(next: EngineSelection | null): void {
  if (!session.chat || next === null) return
  const chat = session.chat
  const changed =
    chat.engineId !== next.engineId ||
    chat.model !== next.model ||
    (chat.effort ?? '') !== (next.effort ?? '')
  const rt = foreground ?? foregroundRuntime()
  patchRuntimeChat(rt, {
    engineId: next.engineId,
    model: next.model,
    ...(next.effort ? { effort: next.effort } : {})
  })
  if (!changed || chat.readOnly || chat.manager === null) return
  // With a live AgentSession, setModel/setThinkingLevel own these entries. Before the session is
  // created (configure / first open), record them directly so the file keeps the chosen pair.
  if (rt.live === null || rt.live.chatId !== chat.id) {
    chat.manager.appendModelChange(next.engineId, next.model)
    if (next.effort !== undefined) chat.manager.appendThinkingLevelChange(next.effort)
  }
}

/** Resolve the open chat's stored pair against the current catalog and adopt it. */
function applyEngineSelectionFromChat(): void {
  if (session.chat === null) return
  const resolved = resolveStoredSelection(session.engineCatalog, storedPair(session.chat))
  if (resolved.selection === null) return
  session.selection = resolved.selection
  session.selectionProvisional = (storedPair(session.chat).engineId ?? '') !== '' && !resolved.matched
  if (foreground !== null) {
    foreground.selection = session.selection
    foreground.selectionProvisional = session.selectionProvisional
  }
  if (!session.selectionProvisional) rememberSelection(resolved.selection)
}

/**
 * Apply a discovery answer that arrived while a run was in flight. It is dropped if the user has
 * chosen something since (that choice cleared the flag), and never applied mid-run.
 */
function applyPendingEngineRefresh(): void {
  if (!engineRefreshPending || session.status === 'running' || session.status === 'starting') return
  engineRefreshPending = false
  applyEngineSelectionFromChat()
  emitState()
}

/**
 * Point the runtime at what this chat asked for, and leave the stored pair alone when that pair
 * cannot run yet (CLI detection still probing, provider changed, model removed).
 *
 * `selectionProvisional` is the whole contract: the reply runs on the fallback, so the header names
 * the fallback, but `persistChat` must not write the fallback over the conversation's choice - the
 * discovery answer still has a chance to match it.
 */
function selectForChat(record: PiChatRecord): void {
  engineRefreshPending = false
  const wanted = storedPair(record)
  const resolved = resolveStoredSelection(session.engineCatalog, wanted)
  const fallback = resolveStoredSelection(session.engineCatalog, {
    engineId: DEFAULT_ENGINE_ID,
    model: provider?.model ?? ''
  })
  session.selection = resolved.selection ?? fallback.selection ?? session.selection
  const preferred = (wanted.engineId ?? '') !== ''
  session.selectionProvisional = preferred && session.selection !== null && !resolved.matched
  if (foreground !== null) {
    foreground.selection = session.selection
    foreground.selectionProvisional = session.selectionProvisional
  }
  if (!session.selectionProvisional) rememberSelection(session.selection)
}

async function configure(input: AgentConfiguration): Promise<void> {
  // Set this before provider validation: `tabOwners` must answer at startup even when the install
  // has no provider yet, so restored tabs can be reconciled without inventing a pid or chat list.
  disposeAllRuntimes()
  chatStore = new ChatSessionStore({ directory: input.chatsDirectory, cwd: process.cwd() })
  session.chats = chatCompatibilityStore(chatStore)
  await chatStore.migrateLegacy()
  const baseUrl = input.provider.baseUrl.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//.test(baseUrl)) throw new Error('Provider base URL must be http(s).')
  if (!input.provider.model.trim()) throw new Error('A model id is required.')
  provider = {
    baseUrl,
    apiKey: input.provider.apiKey.trim(),
    model: input.provider.model.trim(),
    protocol: input.provider.protocol === 'anthropic-messages' ? 'anthropic-messages' : 'openai-chat',
    supportsImages: input.provider.supportsImages === true
  }
  skillsDirectory = input.skillsDirectory
  if (!session.chat) {
    const latest = await chatStore.latest()
    const record = latest ?? (await chatStore.create('New chat'))
    setOpenChat(record)
    const settled = record.messages.map((message) =>
      message.status === 'running'
        ? { ...message, status: 'stopped' as const, ...(message.endedAt ? {} : { endedAt: Date.now() }) }
        : message
    )
    if (settled.some((message, index) => message !== record.messages[index])) {
      record.messages = settled
      attachChat(record)
    }
  }
  if (foreground === null && session.chat !== null) {
    const rt = runtimeFor(session.chat)
    rt.record = session.chat
    foreground = rt
  }

  agentModels = input.agentModels ?? null
  defaultEngine = (input.defaultEngine ?? '').trim()
  lastUsedModels = { ...(input.engineModels ?? {}) }
  siteLearning = input.siteLearning !== false
  searchConfig = input.search ?? null
  cliAllowedTools = []
  cliHost =
    input.cliRuntimeDirectory !== undefined &&
    input.cliBridgePath !== undefined &&
    input.cliExecPath !== undefined
      ? {
          tools: offeredTools(searchConfig),
          allowedTools: () => cliAllowedTools,
          setAllowedTools: (names) => {
            cliAllowedTools = [...names]
          },
          call: (name, args) => executeTool(name, args),
          runtimeDirectory: input.cliRuntimeDirectory,
          bridgePath: input.cliBridgePath,
          execPath: input.cliExecPath,
          platform: process.platform,
          nativeSessions: nativeCliSessions
        }
      : null

  const piSupport = await probePiEngine()
  session.piSupportKnown = piSupport
  // A new provider or key is a new question; an answer cached for the previous account must not
  // become this account's model list.
  forgetDiscoveredModels()
  const built = await buildEngineSet(provider, piSupport, cliHost === null ? {} : { cliHost })
  session.engines = built.engines
  session.engineCatalog = built.catalog
  const generation = ++session.engineGeneration
  session.selectionProvisional = false
  engineRefreshPending = false
  if (session.chat) {
    selectForChat(session.chat)
  } else {
    session.selection = resolveStoredSelection(session.engineCatalog, {
      engineId: DEFAULT_ENGINE_ID,
      model: provider.model
    }).selection
    rememberSelection(session.selection)
  }
  attachChat(session.chat)

  // Started after the provider is known, and never awaited by the caller: a server that hangs on
  // its handshake must not stop the app from having an agent, so the first turn can run without
  // MCP tools and the next one has them.
  mcpConfigPath = input.mcpConfigPath
  void syncMcp(input.mcpConfigPath)
  setRuntimeError(undefined)
  setStatus('idle', 'configure: a new provider and chat state are in place')
  if (foreground !== null) {
    foreground.status = 'idle'
    foreground.runtimeError = undefined
    foreground.runtimeFailure = undefined
    foreground.record = session.chat ?? foreground.record
    foreground.queue = session.queue
    foreground.selection = session.selection
    foreground.selectionProvisional = session.selectionProvisional
  }
  emitState()
  void refreshEngines(generation, piSupport)
}

/**
 * The slow half of configuration: which CLIs are installed, and what each provider lists.
 *
 * Kept off the configure path because both are external processes/network calls; a menu that grows a
 * few seconds after the panel opens is honest, while an app whose agent is unusable until `codex
 * --version` returns is not. Two guards protect the user's work during the wait:
 *
 *   generation  a second configure (provider changed) means this answer describes a runner set the
 *               user no longer has.
 *   revision    the user changed engine, switched chat, or branched while the probe ran. Their
 *               choice owns the selection now; this answer may update the catalog, never the pair.
 *
 * The chat's stored pair is the source of truth when the guard passes - not a value captured before
 * the await, which is how a late answer used to be written into a different conversation.
 */
async function refreshEngines(
  generation: number,
  piSupport: { available: boolean; problem?: string },
  options: { fresh?: boolean } = {}
): Promise<void> {
  if (!provider) return
  const revisionAtStart = session.selectionRevision
  const [launches, directModels, piModels] = await Promise.all([
    cliHost === null ? Promise.resolve<CliLaunch[]>([]) : probeCliEngines(options).catch(() => []),
    session.engines.get(DIRECT_ENGINE)?.listModels().catch(() => []) ?? Promise.resolve([]),
    session.engines.get(PI_ENGINE)?.listModels().catch(() => []) ?? Promise.resolve([])
  ])
  if (generation !== session.engineGeneration || !provider) return
  // Without a host there is no process to run a CLI, so no CLI is advertised either.
  const rebuilt = await buildEngineSet(provider, piSupport, cliHost === null ? {} : { cli: launches, cliHost })
  if (generation !== session.engineGeneration) return
  const discovered = new Map<string, readonly EngineModelInfo[]>()
  if (directModels.length > 0) discovered.set(DIRECT_ENGINE, directModels)
  if (piModels.length > 0) discovered.set(PI_ENGINE, piModels)
  session.engines = rebuilt.engines
  session.engineCatalog = catalogWithModels(rebuilt.facts, discovered)
  // A found-but-failed CLI is retried twice on its own (10 s, then 30 s) and then left alone: the
  // reason goes to the UI so the person can act, and the process stops spawning commands in the dark.
  const failed = launches.some((launch) => launch.failure !== undefined)
  if (failed && session.cliProbeRetries < 2) {
    const delay = session.cliProbeRetries === 0 ? 10_000 : 30_000
    session.cliProbeRetries += 1
    setTimeout(() => {
      if (generation !== session.engineGeneration) return
      void refreshEngines(generation, piSupport, { fresh: true })
    }, delay).unref()
  } else if (!failed) {
    session.cliProbeRetries = 0
  }
  session.unavailableEngines = unusableEngines(launches)
  if (session.selectionRevision === revisionAtStart && session.chat !== null) {
    if (session.status === 'running' || session.status === 'starting') {
      // The run owns the pair it started with (see `run`); changing the global underneath it would
      // still change the header mid-answer. Apply the answer once the run is idle again.
      engineRefreshPending = true
    } else {
      applyEngineSelectionFromChat()
    }
  }
  emitState()
}

/**
 * Accept a message: run it now when the agent is idle, otherwise put it behind the running reply.
 *
 * While running, the answer used to be `accepted: false` - the typed text stayed in the box and the
 * user had to try again. Queueing keeps it, in the agent process, so closing the panel does not lose
 * it. The message is still one message: it starts its own run when its turn comes.
 */
async function ensureForegroundRuntime(): Promise<ChatRuntime> {
  const record = await ensureChat()
  if (foreground === null || foreground.chatId !== record.id) setOpenChat(record)
  return foreground!
}

async function beginPrompt(request: PromptRequest): Promise<{ accepted: boolean; queued: boolean; id?: string }> {
  if (!provider) throw new Error('Configure a model provider first.')
  if (!request.text.trim()) throw new Error('The prompt is empty.')
  const rt = await ensureForegroundRuntime()
  if (foreground === null) throw new Error('No chat is open.')
  if (rt.record.readOnly === true) throw new Error('This chat is read-only.')
  const imageProblem = imageInputProblem(session.engineCatalog, session.selection, request.images?.length ?? 0)
  if (imageProblem !== null) throw new Error(imageProblem)
  if (rt.status === 'running') {
    return queueRunningPrompt(request, queuePort(rt))
  }
  await startPrompt(rt, request)
  return { accepted: true, queued: false }
}

const queuePort = (rt: ChatRuntime): QueueControlPort => ({
  getQueue: () => rt.queue,
  setQueue: (items) => writeQueue(rt, items),
  live: rt.live !== null && rt.live.chatId === rt.record.id ? { session: rt.live.handle.session, mapper: rt.live.mapper } : null,
  isActive: () => rt.status === 'running',
  emit: () => {
    if (isForeground(rt)) emitState()
  },
  continueQueue: () => continueQueue(rt)
})

const currentToolSignature = (): string => piActiveToolNames(searchConfig, mcp).join('\n')

/** Open (or reuse) the live pi AgentSession for one conversation. */
async function ensureLiveSession(rt: ChatRuntime): Promise<LivePiSession> {
  if (!provider) throw new Error('Configure a model provider first.')
  const record = isForeground(rt) ? await ensureChat() : rt.record
  if (record.readOnly) throw new Error('This chat is read-only.')
  const signature = currentToolSignature()
  if (rt.live !== null && rt.live.chatId === record.id && rt.live.toolSignature === signature) {
    record.messages = rt.live.mapper.rows
    rt.record = record
    if (isForeground(rt)) attachChat(record)
    return rt.live
  }
  disposeLive(rt)
  if (chatStore === null) throw new Error('Chat storage is not configured.')
  const loaded = record.manager !== null ? record : await chatStore.load(record.id)
  if (loaded === null || loaded.readOnly || loaded.manager === null) throw new Error('This chat is read-only.')
  rt.record = loaded
  if (isForeground(rt)) attachChat(loaded)
  const selection = isForeground(rt) ? session.selection : rt.selection
  if (selection === null) throw new Error('Configure a model provider first.')
  rt.selection = selection
  const runtime = await createAsterModelRuntime({ modelsPath: null })
  const model = await resolveModelForSelection(runtime, selection, loaded.id)
  const toolSpecs = engineTools(offeredTools(searchConfig), mcp)
  const activeNames = toolSpecs.map((tool) => tool.name)
  const execute: PiToolExecutor = async (name, args, context) => {
    const work = executeTool(name, args, {
      ...(context.signal === undefined ? {} : { signal: context.signal }),
      callId: context.callId,
      onProgress: (subagents) => {
        context.onProgress?.({
          callId: context.callId,
          subagents: subagents.map((entry) => ({ ...entry }))
        })
      }
    }, rt)
    const workName = `${name}:${context.callId}`
    rt.inflight.set(workName, work)
    try {
      return await work
    } finally {
      rt.inflight.delete(workName)
    }
  }
  const tools = await buildPiTools({
    tools: toolSpecs,
    execute,
    supportsImages: () => provider?.supportsImages === true
  })
  const mapper = new AsterPiEventMapper({
    rows: loaded.messages,
    sessionManager: loaded.manager,
    engineId: selection.engineId,
    ...(engineById(session.engineCatalog, selection.engineId) === undefined
      ? {}
      : { engineName: engineById(session.engineCatalog, selection.engineId)!.name }),
    model: selection.model,
    onSteerDelivered: (wireText) => markSteerDelivered(queuePort(rt), wireText)
  })
  const basePrompt = await systemPrompt(await skillCatalog(skillsDirectory))
  const handle = await createAsterPiSession({
    cwd: process.cwd(),
    agentDir: process.cwd(),
    runtime,
    model: model as Model<string>,
    thinkingLevel: asterThinkingLevel(negotiateEffort(selection.effort, modelInfoOf(session.engineCatalog, selection)?.effortLevels ?? []).effort),
    sessionManager: loaded.manager,
    systemPrompt: basePrompt,
    buildSystemPrompt: async () => systemPrompt(await skillCatalog(skillsDirectory)),
    contextBudget: { tokens: contextBudgetTokens, chars: contextBudgetChars },
    tools,
    activeTools: activeNames,
    onEvent: (event: AgentSessionEvent) => {
      const current = rt.live !== null && rt.live.chatId === loaded.id ? rt.live.mapper : mapper
      current.apply(event)
      if (event.type === 'session_info_changed' && typeof event.name === 'string') {
        patchRuntimeChat(rt, { summary: { ...rt.record.summary, name: event.name } })
      }
      if (isForeground(rt)) emitStreamEvent(event, event.type === 'message_update' ? () => { emitStreamingDelta(rt.chatId, current, () => isForeground(rt), () => ++session.stateRevision, post) } : emitState)
    }
  })
  loaded.messages = mapper.rows
  rt.record = loaded
  if (isForeground(rt)) attachChat(loaded)
  const live: LivePiSession = {
    chatId: loaded.id,
    record: loaded,
    runtime,
    handle,
    mapper,
    toolSignature: signature,
    engineId: selection.engineId,
    model: selection.model
  }
  rt.live = live
  return live
}

/** A fresh token for a run in one conversation; background runs never touch the foreground's token. */
function beginRunToken(rt: ChatRuntime): string {
  if (isForeground(rt)) {
    session.generation++
    rt.generation = session.generation
    rt.generationToken = session.generation.toString()
    session.generationToken = rt.generationToken
  } else {
    rt.generation++
    rt.generationToken = `${rt.chatId}:${rt.generation}`
  }
  return rt.generationToken
}

/** End whatever run is current for one conversation, so every guard inside it answers "not mine". */
function endRun(rt: ChatRuntime): void {
  if (isForeground(rt)) {
    session.generation++
    rt.generation = session.generation
    rt.generationToken = session.generation.toString()
    session.generationToken = rt.generationToken
  } else {
    rt.generation++
    rt.generationToken = `${rt.chatId}:${rt.generation}`
  }
}

async function startPrompt(rt: ChatRuntime, request: PromptRequest, wireText?: string): Promise<void> {
  if (rt.record.readOnly === true) throw new Error('This chat is read-only.')
  const token = beginRunToken(rt)
  writeCurrentRunSkill(rt, request.skill ?? null)
  if (isForeground(rt)) clearRunStopReasonAtRunStart()
  rt.runStopReason = undefined
  writeAbortController(rt, new AbortController())
  writeStatus(rt, 'running', 'startPrompt: this turn takes the session')
  writeRuntimeError(rt, undefined)
  writeEffortAdjusted(rt, false)
  const live = await ensureLiveSession(rt)
  if (token !== rt.generationToken) return
  const selection = isForeground(rt) ? session.selection : rt.selection
  writeEffortAdjusted(rt, selection !== null && negotiateEffort(selection.effort, modelInfoOf(session.engineCatalog, selection)?.effortLevels ?? []).adjusted)
  const record = rt.record
  if (record.summary.name === 'New chat' && record.messages.length === 0) {
    const name = request.text.trim().slice(0, 80)
    patchRuntimeChat(rt, { summary: { ...record.summary, name } })
    if (record.manager !== null && !record.readOnly) record.manager.appendSessionInfo(name)
  }
  const runStart = rt.record.messages.length
  live.mapper.beginPrompt(promptRowInput(request))
  if (isForeground(rt)) emitState()
  void runPrompt(rt, token, live, request, runStart, wireText).catch((error: unknown) => {
    if (token !== rt.generationToken) return
    const stopped = isForeground(rt) ? runStopReason() !== undefined : rt.runStopReason !== undefined
    if (stopped) {
      writeStatus(rt, 'idle', 'run: ended with a recorded reason, so it is idle whatever ended it')
      writeRuntimeError(rt, undefined)
      persistRuntimeChat(rt)
      if (isForeground(rt)) emitState()
      return
    }
    writeStatus(rt, 'error', 'run: the turn failed on its own')
    const message = error instanceof Error ? error.message : String(error)
    writeRuntimeFailure(rt, message, piRuntimeFailure(message, provider, selection))
    persistRuntimeChat(rt)
    if (isForeground(rt)) emitState()
  })
}

async function runPrompt(rt: ChatRuntime, token: string, live: LivePiSession, request: PromptRequest, runStart: number, wireText?: string): Promise<void> {
  const images = (request.images ?? []).map((image) => ({
    type: 'image' as const,
    data: image.data,
    mimeType: image.mediaType
  }))
  live.handle.session.setActiveToolsByName(piActiveToolNames(searchConfig, mcp))
  await live.handle.session.prompt(wireText ?? wireTextFor(request), {
    expandPromptTemplates: false,
    ...(images.length > 0 ? { images } : {})
  })
  if (token !== rt.generationToken) return
  const outcome = live.mapper.outcome ?? 'completed'
  holdQueuedSteers(queuePort(rt))
  if (outcome === 'completed') {
    writeStatus(rt, 'idle', 'run: the reply finished')
    writeRuntimeError(rt, undefined)
    persistRuntimeChat(rt)
    if (isForeground(rt)) {
      emitState()
      applyPendingEngineRefresh()
    }
    learnAfterRun(rt, runStart)
    continueQueue(rt)
    return
  }
  if (outcome === 'aborted') {
    writeStatus(rt, 'idle', 'run: stopped')
    persistRuntimeChat(rt)
    if (isForeground(rt)) emitState()
    return
  }
  writeStatus(rt, 'error', 'run: the model returned an error')
  const message = live.mapper.runtimeError ?? 'The model returned an error.'
  writeRuntimeFailure(rt, message, piRuntimeFailure(message, provider, isForeground(rt) ? session.selection : rt.selection))
  persistRuntimeChat(rt)
  if (isForeground(rt)) emitState()
}

/** Start the oldest queued message for one chat, if that chat is idle. */
function continueQueue(rt: ChatRuntime = foregroundRuntime()): void {
  if (rt.status !== 'idle' || rt.queue.length === 0) return
  const selection = isForeground(rt) ? session.selection : rt.selection
  const imageProblem = imageInputProblem(session.engineCatalog, selection, rt.queue[0]?.request.images?.length ?? 0)
  if (imageProblem !== null) {
    writeStatus(rt, 'error', 'continueQueue: the queued message cannot carry its image')
    writeRuntimeError(rt, imageProblem)
    persistRuntimeChat(rt)
    if (isForeground(rt)) emitState()
    return
  }
  const next = takeNextMessage(holdPendingSteers(rt.queue))
  if (!next) return
  writeQueue(rt, next.items)
  void startPrompt(rt, next.item.request).catch((error: unknown) => {
    writeStatus(rt, 'error', 'continueQueue: the queued prompt could not start')
    const message = error instanceof Error ? error.message : String(error)
    writeRuntimeFailure(rt, message, piRuntimeFailure(message, provider, isForeground(rt) ? session.selection : rt.selection))
    persistRuntimeChat(rt)
    if (isForeground(rt)) emitState()
  })
}

/** Run the last user turn again in place; the failed reply stays on an abandoned branch. */
async function retryTurn(): Promise<AgentState> {
  const rt = foregroundRuntime()
  if (rt.status === 'running') throw new Error('Wait for the current reply to finish.')
  if (rt.record.readOnly === true) throw new Error('This chat is read-only.')
  const live = await ensureLiveSession(rt)
  const selection = isForeground(rt) ? session.selection : rt.selection
  const engine = selection ? engineById(session.engineCatalog, selection.engineId) : undefined
  await retryLastTurn({
    manager: live.record.manager,
    session: live.handle.session,
    live,
    ...(engine === undefined ? {} : { engineName: engine.name }),
    attach: (record) => {
      const next = record as PiChatRecord
      rt.record = next
      if (rt.live !== null) rt.live.record = next
      if (isForeground(rt)) attachChat(next)
    },
    emit: () => {
      if (isForeground(rt)) emitState()
    },
    markDeliveredSteer: (wireText) => markSteerDelivered(queuePort(rt), wireText),
    startPrompt: (request, wireText) => startPrompt(rt, request, wireText)
  })
  return currentState()
}

/**
 * The process side of `src/agent/send-now.ts`: the same functions the old inline send-now used, as an
 * interface so the stop-window interleaving has a test. `beginStop` returns the generation it created,
 * which the helper checks after the wait to learn whether a newer request already took the run.
 */
function sendNowHost(): SendNowHost<AgentState> {
  const rt = foregroundRuntime()
  return {
    queue: () => (isForeground(rt) ? session.queue : rt.queue),
    setQueue: (items) => {
      if (isForeground(rt)) session.queue = items
      rt.queue = items
    },
    status: () => (isForeground(rt) ? session.status : rt.status),
    beginStop: () => {
      // The one place a stop is written outside `stop()`, because send-now takes the message over without
      // going through the skill flow. It ends the run the same way, or the reply it replaced keeps running.
      endCurrentRun()
      abortActiveRun()
      setStatus('idle', 'sendNow: the message being taken over ends the run it replaces')
      rt.status = 'idle'
      beginStopWait()
      markStopped()
      return session.generation
    },
    settleStop: async () => {
      try {
        await stopWithin([...rt.inflight].map(([name, work]): PendingWork => ({ name, work })))
      } finally {
        endStopWait()
      }
      holdQueuedSteers(queuePort(rt))
      writeRuntimeError(rt, undefined)
      persistRuntimeChat(rt)
      if (isForeground(rt)) emitState()
      applyPendingEngineRefresh()
    },
    generation: () => session.generation,
    start: (request) => {
      void startPrompt(rt, request).catch((error: unknown) => {
        writeStatus(rt, 'error', 'sendNow: the replacement prompt could not start')
        const message = error instanceof Error ? error.message : String(error)
        writeRuntimeFailure(rt, message, piRuntimeFailure(message, provider, isForeground(rt) ? session.selection : rt.selection))
        if (isForeground(rt)) emitState()
      })
    },
    resumeQueue: () => continueQueue(rt),
    emit: () => {
      if (isForeground(rt)) emitState()
    },
    state: currentState
  }
}

/**
 * Switch the runner for the open conversation.
 *
 * Refused while a reply is running: the stream belongs to the old runner, and attaching it to a
 * transcript the new runner never produced would be a lie about what ran. The rest of the
 * conversation is handed over through the same wire history, so there is one transcript and one
 * chat record - the divider is a display message, not a second history.
 */
async function switchEngine(input: { engineId: string; model: string; effort?: string | null }): Promise<AgentState> {
  if (session.chat?.readOnly === true) throw new Error('This chat is read-only.')
  const plan = planEngineSwitch(session.engineCatalog, session.selection?.engineId, input, session.status)
  if (!plan.ok) {
    throw new Error(
      plan.reason === 'running'
        ? 'Stop the current reply before switching engines.'
        : plan.reason === 'unknown-model'
          ? 'That model is not offered by this engine.'
          : plan.reason === 'not-ready'
            ? 'That engine is not available.'
            : 'That engine does not exist.'
    )
  }
  const target = engineById(session.engineCatalog, input.engineId)!
  const model = target.models.find((entry) => entry.id === input.model)!
  const queuedImages = session.queue.reduce((count, item) => count + (item.request.images?.length ?? 0), 0)
  const imageProblem = imageInputProblem([target], { engineId: target.id }, queuedImages)
  if (imageProblem !== null) throw new Error(`${imageProblem} Answer or remove the queued messages first.`)
  const next: EngineSelection = {
    engineId: target.id,
    model: model.id,
    ...(input.effort ? { effort: input.effort } : {})
  }
  const previousEngineId = session.selection?.engineId
  const rt = foregroundRuntime()
  session.selection = next
  session.selectionProvisional = false
  rt.selection = next
  rt.selectionProvisional = false
  session.selectionRevision++
  engineRefreshPending = false
  const effort = negotiateEffort(next.effort, modelInfoOf(session.engineCatalog, next)?.effortLevels ?? [])
  writeEffortAdjusted(rt, effort.adjusted)
  const live = await ensureLiveSession(rt)
  if (session.chat) {
    // A CLI session contains only what ran inside that CLI. Leaving the runner means the intervening
    // turns (answered by Direct or pi) will never be in it, so resuming it after switching back
    // would restore a conversation with holes. The next CLI turn starts a fresh session fed the
    // whole transcript - the same fallback a pruned session gets. The skill writer's background
    // session for this chat goes too: it is an implementation detail of this conversation and must
    // not outlive the engine that produced it.
    if (plan.changed && previousEngineId !== undefined && previousEngineId !== next.engineId) {
      forgetChatCliSessions([previousEngineId], session.chat.id, nativeCliSessions)
    }
    await applySelectionToLive(live, next)
    patchRuntimeChat(rt, {
      engineId: next.engineId,
      model: next.model,
      ...(next.effort ? { effort: next.effort } : {})
    })
    if (plan.changed) {
      live.mapper.addUiRow({
        id: crypto.randomUUID(),
        role: 'assistant',
        text: '',
        kind: 'engine-switch',
        engineId: next.engineId,
        engineName: target.name,
        model: next.model,
        status: 'done',
        startedAt: Date.now(),
        endedAt: Date.now()
      })
    }
  }
  // A successful switch is also the global answer to "which engine am I on": the next new chat starts
  // here, with this model. Recording it on success (not on the click) means a refused switch changes
  // neither, and using `next` rather than the request means the pair is where the switch landed.
  defaultEngine = next.engineId
  lastUsedModels = { ...lastUsedModels, [next.engineId]: next.model }
  emitState()
  return currentState()
}

// Captured synchronously before the async run starts.

/** End the foreground run, so every guard inside it starts answering "not mine". */
function endCurrentRun(): void {
  endRun(foregroundRuntime())
}

/** Abort the active pi run and the legacy abort signal, tracking pi's abort promise for Stop. */
function abortActiveRun(rt: ChatRuntime = foregroundRuntime()): void {
  rt.abortController?.abort()
  const live = rt.live
  if (live === null) return
  const work = live.handle.session.abort()
  const workName = 'pi:abort'
  rt.inflight.set(workName, work)
  void work.finally(() => rt.inflight.delete(workName))
}

/**
 * Stop the running turn, and say what happened to the calls it had in flight.
 *
 * `deferEmit` exists for the one caller that must not publish the ending twice: a skill deletion stops the
 * run *and* records why, and the renderer acts on the first push it sees. Emitting here first sent "idle,
 * no reason" - a card read that as "finished" and showed an interrupted run's half-written text as its
 * result - and the reason arrived in a second push nobody was waiting for. The caller records the reason
 * and then emits once, so every push that ends a run already says why it ended.
 */
async function stop(
  options: { deferEmit?: boolean } = {}
): Promise<{ stopped: boolean; status: 'stopped' | 'nothing-to-stop' | 'gave-up'; text: string }> {
  const rt = foreground
  if (rt === null || rt.status !== 'running') {
    const outcome = await stopWithin([])
    return { stopped: false, status: outcome.status, text: describeStop(outcome) }
  }
  // The run's own guards compare `token` against `generationToken`, and until this line existed only a new
  // run moved `generationToken`: after a stop every `token !== generationToken` check still said "current",
  // so the aborted turn's rejection came back through the run's catch and was published as a failure.
  endCurrentRun()
  abortActiveRun()
  setStatus('idle', 'stop: the run the person stopped is over')
  rt.status = 'idle'
  markStopped()
  // A stop the person pressed has a reason like any other. Only on this path: `deferEmit` belongs to the
  // skill removal, whose caller records the real reason after the await and publishes one state - writing
  // `user` here first would be a value that is overwritten before anybody can read it, and a lie if it ever
  // were read.
  if (options.deferEmit !== true) markStopReason('user')
  let outcome: StopOutcome
  beginStopWait()
  try {
    outcome =
      rt.inflight.size === 0
        ? // Nothing else to wait for, so this turn is stopped here and now. `stopWithin([])` answers
          // "nothing-to-stop", and saying that about a run that was running is simply false - it was
          // read, in the window, as "the plan and the status disagree".
          { status: 'stopped', waitedMs: 0 }
        : await stopWithin([...rt.inflight].map(([name, work]): PendingWork => ({ name, work })))
  } finally {
    endStopWait()
  }
  holdQueuedSteers(queuePort(rt))
  // Only a stop that could not finish its work is an error. The sentence for a clean stop is the card's, and
  // putting it here is what made the panel say "needs attention" about a run the person ended on purpose.
  if (isForeground(rt)) setRuntimeError(stopRuntimeError(outcome))
  rt.runtimeError = stopRuntimeError(outcome)
  rt.runtimeFailure = undefined
  persistRuntimeChat(rt)
  if (options.deferEmit !== true && isForeground(rt)) emitState()
  if (isForeground(rt)) applyPendingEngineRefresh()
  return { stopped: true, status: outcome.status, text: describeStop(outcome) }
}

async function ensureChat(): Promise<PiChatRecord> {
  return ensureChatRecord(chatStore, () => session.chat, (record) => setOpenChat(record))
}

async function listChats(): Promise<ChatSummary[]> {
  await ensureChat()
  persistChat()
  return chatStore?.list() ?? []
}

/**
 * The four things that belong to the conversation on screen, cleared as one act when another conversation
 * takes its place (`newChat`, `openChat`, a `deleteChat` that replaces the open chat, `branchChat`).
 */
function resetConversationScopedState(): void {
  session.queue = []
  if (foreground !== null) foreground.queue = []
  setRuntimeError(undefined)
  if (foreground !== null) {
    foreground.runtimeError = undefined
    foreground.runtimeFailure = undefined
  }
  effortAdjusted = false
  if (foreground !== null) foreground.effortAdjusted = false
  clearRunStopReasonForConversationSwitch()
  if (foreground !== null) foreground.runStopReason = undefined
}

/**
 * After a run that ended normally: let the background model read this run's own work and rewrite
 * the notes of the sites it touched. Deliberately outside the run: a slow or failed model must not
 * hold the next message, and its answer is never part of the conversation.
 */
function learnAfterRun(rt: ChatRuntime, runStart: number): void {
  if (!siteLearning || skillsDirectory === '') return
  const messages = rt.record.messages.slice(runStart)
  if (messages.length === 0) return
  void learnFromRun({
    skillsDir: skillsDirectory,
    messages,
    pages: pagesFromRun(messages),
    interpret: async (request) => (await backgroundTurns.activityInterpret(request, {
      selection: rt.selection,
      engineCatalog: session.engineCatalog,
      engines: session.engines
    })).text
  }).catch((error: unknown) => {
    console.warn('[site-learning]', error instanceof Error ? error.message : String(error))
  })
}

/**
 * The budget one turn is allowed to send, in estimated tokens.
 *
 * Deliberately generous: this exists to stop an unbounded history from growing until the provider
 * refuses, not to trim by a few percent. Below it, the conversation is sent as-is, because trimming a
 * short conversation only loses detail.
 */
const contextBudgetTokens = 60_000

/**
 * Characters one turn may send, at most. `ASTER_CONTEXT_BUDGET_CHARS` overrides the default so an
 * install pointed at a stricter relay can be tightened without a rebuild; the default matches Kaze's
 * MAX_TRANSCRIPT (40k).
 */
const contextBudgetChars = resolveContextBudgetChars(
  Number(process.env.ASTER_CONTEXT_BUDGET_CHARS)
)

const liveModel = createLiveModel({
  provider: () => provider,
  engines: () => session.engines,
  engineCatalog: () => session.engineCatalog,
  budgetTokens: contextBudgetTokens,
  budgetChars: contextBudgetChars
})
const { resolveModelForSelection, applySelectionToLive } = liveModel























function browserCall(method: string, args: unknown, chatId?: string): Promise<unknown> {
  const id = ++rpcId
  const { promise, resolve, reject } = Promise.withResolvers<unknown>()
  pendingBrowser.set(id, { resolve, reject })
  // Owner vocabulary is defined by ownerForChat/ownerForAgent; a background chat's tool call carries its
  // own owner so the main process routes the result to that chat, never to the one on screen.
  const owner = chatId !== undefined
    ? ownerForChat(chatId)
    : session.chat === null ? ownerForAgent(process.pid) : ownerForChat(session.chat.id)
  post({ type: 'browser', id, method, params: args, owner })
  return promise
}

/**
 * Start (or restart) the MCP servers named by `mcp.json`.
 *
 * A missing file is not an error - it is the default state of an install nobody has configured.
 * A malformed one is reported once, in the reason, because a settings page that silently lists no
 * servers when the file has a typo is indistinguishable from one with no servers configured.
 */
async function syncMcp(configPath: string | undefined): Promise<void> {
  if (configPath === undefined || configPath.trim() === '') {
    mcp.stopAll()
    session.mcpProblem = null
    return
  }
  try {
    const text = await readFile(configPath, 'utf8')
    const parsed = sanitizeMcpConfig(JSON.parse(text))
    session.mcpProblem =
      parsed.problems.length === 0
        ? null
        : parsed.problems.map((problem) => `第 ${problem.index + 1} 项：${problem.reason}`).join('；')
    await mcp.sync(parsed.servers)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    session.mcpProblem = code === 'ENOENT' ? null : `读取 mcp.json 失败：${(error as Error).message}`
    mcp.stopAll()
  }
}

/**
 * Stop whatever is using `name`, so the file can go away.
 *
 * Shared by Undo and by the skills page's delete: one rule, one place (the last time three write paths
 * had their own copies of a lock, one of them was wrong). Queued runs with the same skill are dropped
 * first - they would only start by reading the file that is about to disappear.
 */
async function stopSkillRuns(name: string): Promise<'settled' | 'timeout' | 'nothing'> {
  const plan = planSkillRemoval(
    runningSkill(),
    session.queue.map((item) => ({ id: item.id, ...(item.request.skill === undefined ? {} : { skill: item.request.skill }) })),
    name
  )
  if (plan.dropped.length > 0) {
    const dropped = new Set(plan.dropped)
    session.queue = session.queue.filter((item) => !dropped.has(item.id))
    if (foreground !== null) foreground.queue = session.queue
    emitState()
  }
  const backgroundRuns: ChatRuntime[] = []
  for (const rt of runtimes.values()) {
    if (isForeground(rt)) continue
    const dropped = new Set(rt.queue.filter((item) => item.request.skill === name).map((item) => item.id))
    if (dropped.size > 0) writeQueue(rt, rt.queue.filter((item) => !dropped.has(item.id)))
    if (rt.status === 'running' && rt.currentRunSkill === name) backgroundRuns.push(rt)
  }
  // Nothing is using the skill, so this removal stops nothing - and `runStopReason()` still describes the
  // previous run. Leaving it there let the next card read somebody else's ending (#13); clearing it here is the
  // other half of the card's `sawRunning` guard.
  if (!plan.stopRunning) {
    if (backgroundRuns.length === 0) {
      clearRunStopReasonWhenRemovalStopsNothing()
      return 'nothing'
    }
  }

  let capTimer: ReturnType<typeof setTimeout> | undefined
  const cap = new Promise<null>((resolve) => {
    capTimer = setTimeout(() => resolve(null), SKILL_REMOVAL_STOP_MS)
  })
  let outcome: Awaited<ReturnType<typeof stop>> | null = null
  let threw = false
  let stopWork: ReturnType<typeof stop> | null = null
  if (plan.stopRunning) {
    // The one emit for this ending is below, after the reason is recorded - `stop()` must not publish an
    // "idle, no reason" state first, or the card acts on that one and calls an interrupted run finished.
    stopWork = stop({ deferEmit: true })
    try {
      outcome = await Promise.race([stopWork, cap])
    } catch (error) {
      threw = true
      console.warn(`[skills] stop for "${name}" failed:`, error)
    } finally {
      clearTimeout(capTimer)
    }
  } else {
    clearTimeout(capTimer)
  }

  let backgroundSettled = true
  for (const rt of backgroundRuns) {
    endRun(rt)
    abortActiveRun(rt)
    writeStatus(rt, 'idle', 'stopSkillRuns: the background run using this skill is over')
    markStopped(rt)
    const bgOutcome = rt.inflight.size === 0
      ? { status: 'stopped' as const, waitedMs: 0 }
      : await stopWithin([...rt.inflight].map(([name, work]): PendingWork => ({ name, work })))
    if (bgOutcome.status === 'gave-up') backgroundSettled = false
    markStopReason(removalStopReason({ stopped: true, status: bgOutcome.status }, false), rt)
    persistRuntimeChat(rt)
  }

  if (!plan.stopRunning) {
    return backgroundSettled ? 'settled' : 'timeout'
  }
  const reason = removalStopReason(outcome, threw)
  markStopReason(reason)
  persistChat()
  emitState()
  if (outcome === null && stopWork !== null) {
    void stopWork.then(
      () => emitState(),
      () => undefined
    )
  }
  return reason === 'skill-removed' || reason === 'skill-removed-inconsistent' ? 'settled' : 'timeout'
}

const SKILL_REMOVAL_STOP_MS = 2_000

/**
 * Undo a save: restore the snapshot that was there, or remove what was created. A file changed by
 * something other than this card is left alone and said so. A failed delete or restore throws before
 * the card is marked undone - "undone" is a claim about the file, not about the attempt.
 */
async function undoSavedSkill(messageId: string): Promise<AgentState> {
  return withExclusive('skill-undo', async () => {
    const message = session.transcript.find((entry) => entry.id === messageId && entry.kind === 'skill-saved')
    if (message === undefined || typeof message.result !== 'object' || message.result === null) {
      throw new Error('这张卡片已经不在对话里了。')
    }
    const card = message.result as Partial<SkillSavedCard>
    if (typeof card.name !== 'string' || typeof card.content !== 'string') throw new Error('这张卡片没有可撤销的技能。')
    // Undo means "I do not want this", and a run still using it would read a file that is about to go.
    // Stopping first is what keeps that from arriving as an ENOENT after the click.
    await stopSkillRuns(card.name)
    const current = await readSkill(skillsDirectory, card.name).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    })
    const plan = planSkillUndo(
      {
        action: card.action === 'updated' ? 'updated' : 'created',
        name: card.name,
        content: card.content,
        previous: typeof card.previous === 'string' ? card.previous : null,
        ...(card.undone === true ? { undone: true } : {})
      },
      current
    )
    if (plan.kind === 'already-undone') return currentState()
    if (plan.kind === 'refused') {
      throw new Error(
        plan.reason === 'changed'
          ? '这个技能在保存后又改过，先别撤销。'
          : plan.reason === 'missing'
            ? '这个技能已经不在了。'
            : '这张卡片没有可恢复的旧内容。'
      )
    }
    if (plan.kind === 'delete') {
      // The whole folder, like the store: a removed skill's supporting files go with it.
      await rm(skillDirectory(skillsDirectory, card.name), { recursive: true, force: true })
    } else if (plan.kind === 'restore') {
      await skillStore.saveSkillFile(card.name, plan.content)
    }
    patchMessage(messageId, { result: { ...card, undone: true } })
    persistChat()
    emitState()
    return currentState()
  })
}


/**
 * The ports `delegate` and `replay_skill` run against. Getters rather than values: the engine
 * catalog, the selection and the engines map are all replaced when a configure lands, and a port
 * that captured them at module load would answer with the state from before the user changed
 * anything - the failure `#104` paid for once already.
 */
const delegatePortFor = (rt?: ChatRuntime): DelegatePort => ({
  offeredTools: () => offeredTools(searchConfig),
  executeTool: (name, args, context) => executeTool(name, args, context, rt),
  engineCatalog: () => session.engineCatalog,
  selection: () => (rt === undefined ? session.selection : rt.selection),
  subagentModel: () => agentModels?.subagent ?? null,
  engines: () => session.engines,
  runSubagents // 注入的理由同 executeTool：它会起真引擎，测试里不能有
})

const replayPortFor = (rt?: ChatRuntime): ReplayPort => ({
  readSkill: (name) => readSkill(skillsDirectory, name),
  browserCall: (method, args) => browserCall(method, args, rt?.chatId)
})

async function executeTool(name: string, args: Record<string, unknown>, context?: ToolContext, rt?: ChatRuntime): Promise<unknown> {
  // A helper cannot delegate, schedule or reconfigure: there is nobody behind it to answer a second
  // layer, and the limits are about the main run.
  if (context?.helper === true && !HELPER_TOOLS.has(name)) {
    throw new Error(`${name} is not available to a helper.`)
  }
  if (name === 'delegate') return runDelegate(args, context, delegatePortFor(rt))
  if (name === 'list_skills') return listSkills(skillsDirectory)
  if (name === 'read_skill') return { name: String(args.name), content: await readSkill(skillsDirectory, String(args.name)) }
  if (name === 'replay_skill') return runSkillReplay(args, replayPortFor(rt))
  if (name.startsWith('mcp__')) {
    // External tool. Its failures are returned as text rather than thrown, so the model can read
    // what went wrong and decide - a thrown error ends the turn and says nothing useful.
    try {
      return { content: await mcp.callTool(name, args) }
    } catch (error) {
      return { content: `MCP tool failed: ${(error as Error).message}`, isError: true }
    }
  }
  if (name === 'web_search') {
    if (searchConfig === null) {
      throw new Error('Web search is not configured. Add a search provider key in Settings.')
    }
    const count = typeof args.count === 'number' ? args.count : undefined
    return webSearch(searchConfig, String(args.query), count)
  }
  if (name === 'fetch_page') {
    const maxChars = typeof args.maxChars === 'number' ? args.maxChars : undefined
    return fetchPage(String(args.url), maxChars === undefined ? {} : { maxChars })
  }
  return browserCall(name, args, rt?.chatId)
}



/** Give the turns that already stopped a reason, once the outcome of the stop is known. */
function emitState(): void {
  post({ type: 'event', event: { type: 'agent', state: currentState() } })
}

function currentState(): AgentState {
  const currentChat = session.chat
  const currentEngine = session.selection ? engineById(session.engineCatalog, session.selection.engineId) : undefined
  const stopReason = runStopReason()
  const live = foreground?.live
  return {
    status: session.status,
    revision: ++session.stateRevision,
    configured: providerConfigured(provider),
    providerLabel: provider ? safeHost(provider.baseUrl) : '',
    model: session.selection?.model ?? provider?.model ?? '',
    // One branch, two names: the id is the selection's, the name is only there when the catalog still has it.
    ...(session.selection ? { engineId: session.selection.engineId, ...(currentEngine ? { engineName: currentEngine.name } : {}) } : {}),
    // A stand-in is published with the pair it stood in for: the boolean says that, the record says what.
    ...(session.selectionProvisional ? { selectionProvisional: true, ...provisionalFrom(session.engineCatalog, session.chat, provider?.model ?? '') } : {}),
    ...(session.selection?.effort ? { effort: session.selection.effort } : {}),
    ...(runningSkill() === null ? {} : { runningSkill: runningSkill() as string }),
    ...(stopReason === undefined ? {} : { runStopReason: stopReason }),
    ...(effortAdjusted ? { effortAdjusted: true } : {}),
    engines: structuredClone(session.engineCatalog),
    ...(session.unavailableEngines.length === 0 ? {} : { unavailableEngines: structuredClone(session.unavailableEngines) }),
    queue: summarizeQueue(session.queue),
    ...(live !== null && live !== undefined && live.chatId === currentChat?.id && live.mapper.retry !== undefined ? { retry: { ...live.mapper.retry } } : {}),
    ...(currentChat ? { chatId: currentChat.id, chatName: currentChat.summary.name } : {}),
    ...(currentChat?.readOnly === true ? { chatReadOnly: true } : {}),
    ...runtimeErrorFields(),
    messages: structuredClone(session.transcript)
  }
}

function post(message: AgentToMain | MainToAgent): void {
  cancelStreamEmit(); port.postMessage(message)
}
