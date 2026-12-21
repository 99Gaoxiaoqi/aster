import { app, session as electronSession, utilityProcess, type UtilityProcess, type WebContents } from 'electron'
import { join } from 'node:path'
import type { AgentBrowser } from './browser-router'
import type { AgentEvent } from '../shared/agent-presence'
import { NETWORK_BODY_MAX } from './network-log'
import { approvals } from './interaction/approval'
import { DialogLog, agentDialogAnswer } from './interaction/dialog-log'
import { setAgentPermissionBridge } from './agent-permission-bridge'
import { networkSourceOf } from './interaction/network-source'
import { EXPECT_MAX_TIMEOUT_MS, Interaction, settleWithin } from './interaction/session'
import { refProblemMessage, type RefProblem } from './interaction/refs'
import { assertCallerAllowed, isToolTargetRefusal, resolveToolTarget } from './tool-tab-guard'
import { ownerForAgent } from './tab-owner'
import type { SettingsStore } from './settings-store'
import type { AgentState, AgentModelsSettings, ChatSummary, EngineModelMap, PromptRequest, ProviderConfig } from '../shared/types'
import type { AgentCallMethod, AgentFetchRequest, AgentToMain, MainToAgent } from '../shared/agent-protocol'
import type { SearchConfig } from '../shared/search'
import type { SelectionTaskRequest } from '../shared/selection-card'
import type { MediaQuality } from '../shared/media'
import type { SkillSchedule } from '../shared/skill-file'
import type { OfferedSkill } from '../shared/skill-offer'
import type { BrowserNote } from '../shared/browser-note'

export interface AgentConfig {
  provider: ProviderConfig
  skillsDirectory: string
  chatsDirectory: string
  /** The external-server config file; absent when the install has none. */
  mcpConfigPath: string
  /** Which engine and model non-conversation jobs use; empty strings follow the conversation. */
  agentModels: AgentModelsSettings
  /** The engine new chats start on; `''` keeps inheriting the open conversation's pair. */
  defaultEngine: string
  /** The model each engine was last used with; a new chat on the default engine starts with it. */
  engineModels: EngineModelMap
  /** Whether a finished run teaches site notes (Settings › Agent › Models). */
  siteLearning: boolean
  /** The chosen search service and its key; absent means the agent offers no `web_search`. */
  search?: SearchConfig
  /** Where a CLI engine's generated MCP config lives. */
  cliRuntimeDirectory: string
  /** The compiled MCP bridge a CLI engine spawns. */
  cliBridgePath: string
  /** The binary that runs the bridge as Node (`ELECTRON_RUN_AS_NODE`). */
  cliExecPath: string
}

export class AgentHost {
  private child: UtilityProcess | null = null
  private nextId = 1
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private readonly activeFetches = new Map<number, AbortController>()
  private restartTimer: NodeJS.Timeout | undefined
  private restartCount = 0
  /** A browser call with no chat still gets an identity unique to this process. */
  private readonly fallbackOwner = ownerForAgent(process.pid)
  /**
   * The Profile the current turn started in.
   *
   * #239: a queued turn follows the space on screen when it actually starts; a turn already running
   * keeps the Profile it began in, so a mid-turn space switch cannot move its next tab to a session
   * that lost the sign-in it was using.
   */
  private runProfile: string | null = null
  /**
   * The user's words for the turn currently in flight.
   *
   * This is runtime provenance, not a tool argument: the agent never supplies it and cannot change it.
   * It lives only in memory, is cleared when the turn reaches idle/error, and is never written to a
   * snapshot, log or error sentence. C16 is the criterion that will consume it; this host only owns
   * the value and hands it to `Interaction.act`.
   *
   * The clear is tied to `AgentState.revision`, the child's monotonic per-process counter: an idle that
   * is older than the newest state we have seen belongs to a turn that is already over, and must not
   * erase the words of the one that replaced it.
   */
  private activeUserText: string | null = null
  /**
   * Text of accepted prompts the child has not started yet, in the order it will run them.
   *
   * Nothing here names a turn and nothing is persisted: the child runs accepted prompts in this order,
   * so the next `running` event promotes the head. The cost is memory only, one short string per prompt
   * the user sent while a reply was still running, dropped when that prompt starts or the run errors.
   *
   * Each queued prompt carries the id the child returned, so a withdrawn or delivered message leaves
   * this list as soon as the next state reports it is no longer in `state.queue`. Older children that
   * omit the id keep the bounded fallback: a later turn could be offered the user's own earlier words,
   * never words from anyone else.
   */
  private readonly pendingUserTexts: Array<{ id?: string; text: string; profile: string | null }> = []
  /** The revision at which `activeUserText` was installed; an older idle may not clear it. */
  private activeUserRevision = -1
  private lastStateRevision = -1
  private agentStatus: AgentState['status'] = 'idle'

  /**
   * The interaction state: one generation book per tab (in `Interaction`) and one dialog record per tab.
   * Both live as long as the host, because a reference outlives one tool call by design.
   */
  private readonly interaction: Interaction
  private readonly dialogs = new DialogLog()

  constructor(
    private readonly browser: AgentBrowser,
    private readonly settings: SettingsStore,
    private readonly relay: (event: unknown) => void,
    /** Where the search key lives. Read on every configure, so a changed key reaches the agent. */
    private readonly search: { config(): SearchConfig | null } | null = null,
    /** Injectable for the provenance test; production uses the one Interaction. */
    interaction: Interaction = new Interaction()
  ) {
    this.interaction = interaction
    setAgentPermissionBridge({
      agentTab: (contentsId) => this.browser.agentTabOfContents?.(contentsId) ?? null,
      note: (note) => this.noteBrowser(note)
    })
  }

  /** Set by index.ts. The host announces what the agent is doing to a tab; the manager holds the state. */
  presence: ((tabId: number, event: AgentEvent) => void) | null = null
  /**
   * Set by index.ts. Every browser call, by name and arguments, for the run's visible step. The same
   * place that already knows the tab: nothing here invents a second account of the work.
   */
  activity:
    | ((phase: 'start' | 'end', method: string, params: unknown, result: unknown) => void)
    | null = null

  start(): void {
    this.stoppedIntentionally = false
    clearTimeout(this.restartTimer)
    const child = utilityProcess.fork(join(__dirname, 'agent.js'), [], {
      serviceName: 'Aster Agent',
      stdio: 'inherit',
      env: { ...process.env, ASTER_BROWSER_UA: app.userAgentFallback }
    })
    this.child = child
    child.postMessage({ type: 'fetchBridge' } as MainToAgent)
    child.on('message', (raw: unknown) => this.receive(raw))
    child.on('exit', (code) => this.childExited(child, code))
    void this.configure(this.settings.get().provider).catch(() => undefined)
  }

  /**
   * The child is gone: nothing it was going to say can still arrive, so the run's provenance goes with it.
   * Split from `start` only so the exit path can be exercised without forking a real process.
   */
  private childExited(child: UtilityProcess, code: number): void {
    if (this.child !== child) return
    this.child = null
    for (const entry of this.pending.values()) entry.reject(new Error('The Aster agent process exited.'))
    this.pending.clear()
    for (const controller of this.activeFetches.values()) controller.abort()
    this.activeFetches.clear()
    this.activeUserText = null
    this.activeUserRevision = -1
    this.pendingUserTexts.length = 0
    this.agentStatus = 'error'
    if (!this.stoppedIntentionally) {
      this.relay({
        type: 'agent',
        state: {
          status: 'error',
          configured: this.settings.isConfigured(),
          providerLabel: this.providerLabel(),
          model: this.settings.get().provider.model,
          messages: [],
          error: `The agent stopped with code ${code}. It will start again on your next prompt.`
        }
      })
      const delay = Math.min(30_000, 500 * 2 ** this.restartCount++)
      this.restartTimer = setTimeout(() => this.start(), delay)
    }
  }

  async configure(provider: ProviderConfig): Promise<void> {
    const search = this.search?.config() ?? null
    await this.call('configure', {
      provider,
      skillsDirectory: join(app.getPath('userData'), 'skills'),
      chatsDirectory: join(app.getPath('userData'), 'chats'),
      mcpConfigPath: join(app.getPath('userData'), 'mcp.json'),
      agentModels: this.settings.getAgentModels(),
      defaultEngine: this.settings.getDefaultEngine(),
      engineModels: this.settings.getEngineModels(),
      siteLearning: this.settings.getSiteLearning(),
      ...(search === null ? {} : { search }),
      cliRuntimeDirectory: join(app.getPath('userData'), 'cli'),
      cliBridgePath: join(__dirname, 'mcp-bridge.js'),
      cliExecPath: process.execPath
    } satisfies AgentConfig)
  }

  /** What the external servers reported, for the settings page. */
  async mcpStates(): Promise<{ states: unknown[]; problem: string | null }> {
    if (!this.child) return { states: [], problem: null }
    return (await this.call('mcpStates', undefined)) as { states: unknown[]; problem: string | null }
  }

  /** Re-read mcp.json and restart what changed. */
  async reloadMcp(): Promise<{ states: unknown[]; problem: string | null }> {
    if (!this.child) this.start()
    return (await this.call('mcpReload', undefined)) as { states: unknown[]; problem: string | null }
  }

  prompt(params: PromptRequest): Promise<{ accepted: boolean; queued?: boolean; id?: string }> {
    this.restartCount = 0
    const profile = this.browser.currentProfileId()
    // A prompt sent while a turn is already running will be queued by the child; it must not move
    // the running turn's Profile. An idle prompt starts here, so capture its Profile immediately.
    if (this.agentStatus !== 'running' && this.agentStatus !== 'starting') this.runProfile = profile
    if (!this.child) this.start()
    return this.call('prompt', params).then((raw) => {
      const answer = raw as { accepted: boolean; queued?: boolean; id?: string }
      if (answer.accepted) {
        // Keep the FIFO even for a queued prompt: the child runs accepted prompts in this order, so the
        // next `running` event promotes the text without asking the agent for a turn identifier.
        const queued = answer.queued === true
        this.pendingUserTexts.push({
          ...(answer.id === undefined ? {} : { id: answer.id }),
          text: params.text,
          profile: queued ? null : profile
        })
        if (!queued) {
          this.runProfile = profile
          this.promoteUserText()
        }
      }
      return answer
    })
  }

  /** Switch the runner for the open conversation. Rejected by the agent while a reply is running. */
  switchEngine(input: { engineId: string; model: string; effort?: string | null }): Promise<AgentState> {
    return this.call('switchEngine', input) as Promise<AgentState>
  }

  /** Stop the running reply and answer one queued message next. */
  sendNow(id: string): Promise<AgentState> {
    const profile = this.browser.currentProfileId()
    return (this.call('sendNow', { id }) as Promise<AgentState>).then((state) => {
      if (state.status === 'running' || state.status === 'starting') this.runProfile = profile
      return state
    })
  }

  /** Withdraw one still-queued message; an id already consumed is a no-op. */
  queueRemove(id: string): Promise<AgentState> {
    return this.call('queueRemove', { id }) as Promise<AgentState>
  }

  /** Retry the last user turn in place. */
  retry(): Promise<AgentState> {
    return this.call('retry', undefined) as Promise<AgentState>
  }

  stop(): Promise<void> {
    return this.call('stop', undefined) as Promise<void>
  }

  /** Stop one helper of a delegate call; its siblings carry on. */
  stopSubagent(input: { callId: string; index: number }): Promise<boolean> {
    return this.call('stopSubagent', input) as Promise<boolean>
  }

  state(): Promise<AgentState> {
    return this.call('state', undefined) as Promise<AgentState>
  }

  chats(): Promise<ChatSummary[]> {
    return this.call('chats', undefined) as Promise<ChatSummary[]>
  }

  /**
   * The owner strings that exist in the agent process now: every stored chat and the child pid.
   * The list comes from the live process, never from a session file or a pid inferred on the main
   * side. The host's fallback owner is deliberately not added: at startup no fallback call has run
   * yet, and an old `agent:<main-pid>` must not be revived by pid reuse.
   */
  /**
   * Ask the agent to look again for CLIs right now.
   *
   * The cache exists so the app does not spawn two commands per settings read; it must not also stop a
   * person who has just installed one from seeing it. The agent forgets the cached look and probes
   * again, then answers with the new state.
   */
  async refreshEngines(): Promise<AgentState> {
    if (!this.child) this.start()
    return (await this.call('refreshEngines', undefined)) as AgentState
  }

  async liveTabOwners(): Promise<string[]> {
    if (!this.child) this.start()
    return (await this.call('tabOwners', undefined)) as string[]
  }

  chatNew(): Promise<AgentState> {
    return this.call('chatNew', undefined) as Promise<AgentState>
  }

  chatOpen(id: string): Promise<AgentState> {
    return this.call('chatOpen', { id }) as Promise<AgentState>
  }

  chatRename(id: string, name: string): Promise<AgentState> {
    return this.call('chatRename', { id, name }) as Promise<AgentState>
  }

  chatDelete(id: string): Promise<AgentState> {
    return this.call('chatDelete', { id }) as Promise<AgentState>
  }

  /** A new chat holding the open one through `messageId`; the open one is left unchanged. */
  chatBranch(messageId: string, chatId?: string): Promise<AgentState> {
    return this.call('chatBranch', chatId === undefined ? { messageId } : { messageId, chatId }) as Promise<AgentState>
  }

  /**
   * One background model turn for Activity's notes.
   *
   * The agent process owns the runners, so it is also the only place that can honour
   * Settings › Agent › Models and the model's own effort levels. The reply is plain
   * text; a model that is not configured rejects with the provider's own reason.
   */
  activityInterpret(input: { system: string; prompt: string; maxTokens: number }): Promise<{
    text: string
    model: string
  }> {
    return this.call('activityInterpret', input) as Promise<{ text: string; model: string }>
  }

  /**
   * One background turn for the selection card (explain, ask, rewrite).
   *
   * The agent process owns the runners, so the card honours Settings › Agent › Models' background
   * choice and the model's effort levels exactly as Activity's notes do. A model that is not
   * configured rejects with the provider's own reason, which the card shows.
   */
  /**
   * One background turn for "organise my tabs": the grouping itself is decided on the main side, so this
   * wrapper only asks the model for text. A model that is not configured rejects with the provider's own
   * reason, which the panel shows as "this time it could not group".
   */
  organizeTabs(input: { system: string; prompt: string }): Promise<{ text: string; model: string }> {
    return this.call('organizeTabs', input) as Promise<{ text: string; model: string }>
  }

  selectionTurn(request: SelectionTaskRequest): Promise<{ text: string; model: string }> {
    return this.call('selectionTurn', request) as Promise<{ text: string; model: string }>
  }

  /** Write a skill from the whole conversation, or ask the one question only the user can answer. */
  writeSkill(chatId: string, schedule?: SkillSchedule): Promise<AgentState> {
    return this.call('writeSkill', schedule === undefined ? { chatId } : { chatId, schedule }) as Promise<AgentState>
  }

  /**
   * Write a skill from repeated asks, on the background model, with no chat to switch to.
   *
   * The reply card writes through `writeSkill` because its conversation is open; an offer on the Skills
   * page or in the address bar has no card, and hijacking the person's chat for it would be worse than
   * writing quietly.
   */
  offerSkill(params: { text: string; site?: string; count: number; chats: string[]; schedule?: SkillSchedule }): Promise<OfferedSkill> {
    return this.call('offerSkill', params) as Promise<OfferedSkill>
  }

  answerSkill(messageId: string, answer: string): Promise<AgentState> {
    return this.call('answerSkill', { messageId, answer }) as Promise<AgentState>
  }

  editSkill(messageId: string, content: string): Promise<AgentState> {
    return this.call('editSkill', { messageId, content }) as Promise<AgentState>
  }

  /** Stops the runs using a skill, so the file can be deleted. See `skill-run-removal.ts`. */
  stopSkillRuns(name: string): Promise<'settled' | 'timeout' | 'nothing'> {
    return this.call('stopSkillRuns', { name }) as Promise<'settled' | 'timeout' | 'nothing'>
  }

  undoSkill(messageId: string): Promise<AgentState> {
    return this.call('undoSkill', { messageId }) as Promise<AgentState>
  }

  close(): void {
    this.stoppedIntentionally = true
    clearTimeout(this.restartTimer)
    this.child?.kill()
    this.child = null
    for (const controller of this.activeFetches.values()) controller.abort()
    this.activeFetches.clear()
  }

  private stoppedIntentionally = false

  private call<M extends AgentCallMethod>(
    method: M,
    params: Extract<MainToAgent, { type: 'call'; method: M }>['params']
  ): Promise<unknown> {
    const child = this.child
    if (!child) return Promise.reject(new Error('The Aster agent is not running.'))
    const id = this.nextId++
    const { promise, resolve, reject } = Promise.withResolvers<unknown>()
    this.pending.set(id, { resolve, reject })
    // The one assertion in this method, and it states nothing new: the signature already forces
    // `params` to be the payload of this very `method`, so this object is a member of the union by
    // construction. It is a projection back into the union, not a way around the check.
    child.postMessage({ type: 'call', id, method, params } as MainToAgent)
    return promise
  }

  private receive(raw: unknown): void {
    const message = raw as AgentToMain
    if (message?.type === 'result') {
      const entry = this.pending.get(message.id)
      if (!entry) return
      this.pending.delete(message.id)
      if (message.outcome.ok) entry.resolve(message.outcome.result)
      else entry.reject(new Error(message.outcome.error))
      return
    }

    if (message?.type === 'browser') {
      void this.runBrowserMethod(message.id, message.method, message.params, message.owner ?? this.fallbackOwner)
      return
    }

    if (message?.type === 'fetch') {
      void this.fetchForAgent(message.id, message.request)
      return
    }

    if (message?.type === 'fetchAbort') {
      this.activeFetches.get(message.id)?.abort()
      return
    }

    if (message?.type === 'event') {
      if (message.event.type === 'agentMessage') {
        const delta = message.event
        // Shares the snapshot counter: a late delta never moves the counter backwards. It is still
        // relayed like a late snapshot; the renderer's revision guard is what keeps Stop's state.
        if (delta.revision > this.lastStateRevision) this.lastStateRevision = delta.revision
        this.relay(delta)
        return
      }
      const state = message.event.state
      const revision = typeof state.revision === 'number' ? state.revision : undefined
      // A child that predates `revision` sends none, and then the order of events is all there is. That is a
      // compatibility branch, not a hole: every child in this repo increments the counter on every emit
      // (`emitState` in `src/agent/index.ts`), so the fallback only ever runs against an older process.
      // An older event can arrive after a newer one; it must not clear the newer turn's text.
      if (revision !== undefined && revision < this.lastStateRevision) {
        this.relay(message.event)
        return
      }
      if (revision !== undefined) this.lastStateRevision = revision
      this.agentStatus = state.status
      if (state.status === 'running' || state.status === 'starting') {
        this.promoteUserText()
      } else if (state.status === 'idle' || state.status === 'error') {
        if (this.activeUserText !== null && (revision === undefined || revision >= this.activeUserRevision)) {
          this.activeUserText = null
          this.activeUserRevision = -1
        }
        // An error ends the whole run, so queued prompts may never get their own running event.
        if (state.status === 'error') this.pendingUserTexts.length = 0
      }
      if (state.queue !== undefined) {
        const queuedIds = new Set(state.queue.map((item) => item.id))
        for (let index = this.pendingUserTexts.length - 1; index >= 0; index -= 1) {
          const entry = this.pendingUserTexts[index]!
          if (entry.id !== undefined && !queuedIds.has(entry.id)) this.pendingUserTexts.splice(index, 1)
        }
      }
      this.relay(message.event)
    }
  }

  /** Move one accepted prompt into the active slot when the child says a turn is running. */
  private promoteUserText(): void {
    if (this.activeUserText !== null) return
    if (this.agentStatus !== 'running' && this.agentStatus !== 'starting') return
    const next = this.pendingUserTexts.shift()
    if (next === undefined) return
    this.activeUserText = next.text
    this.runProfile = next.profile ?? this.browser.currentProfileId()
    this.activeUserRevision = this.lastStateRevision
  }

  /** Record a browser decision in the conversation, addressed to the agent that asked. */
  noteBrowser(note: BrowserNote): void {
    if (!this.child) return
    void this.call('note', { note }).catch(() => undefined)
  }

  /** Watch a tab's dialogs; an agent-owned tab answers by policy and leaves a visible note. */
  private watchDialogs(tabId: number, contents: WebContents): void {
    const auto = this.browser.agentDriven?.(tabId) === true
    this.dialogs.watch(
      tabId,
      contents,
      auto
        ? {
            answer: (dialog) => agentDialogAnswer(dialog.type),
            onAnswer: (dialog, answer) => {
              this.noteBrowser({
                kind: 'dialog',
                type: dialog.type,
                decision: answer.accept ? 'accepted' : 'dismissed',
                message: dialog.message,
                ...(dialog.url === '' ? {} : { url: dialog.url })
              })
            }
          }
        : {}
    )
  }

  /** The Profile label attached to browser tool results. */
  private profileTag(tabId: number | null | undefined): { profile?: string } {
    if (tabId === null || tabId === undefined) return {}
    const tab = this.browser.listTabs().find((entry) => entry.id === tabId)
    return tab?.profileId === undefined ? {} : { profile: tab.profileId }
  }

  /** Send one agent HTTP(S) request through Chromium's network stack (and therefore the proxy). */
  private async fetchForAgent(
    id: number,
    request: AgentFetchRequest,
    fetchImpl: (input: string, init: RequestInit) => Promise<Response> = (input, init) =>
      electronSession.defaultSession.fetch(input, init) as Promise<Response>
  ): Promise<void> {
    const post = (message: MainToAgent): void => {
      this.child?.postMessage(message)
    }
    const controller = new AbortController()
    this.activeFetches.set(id, controller)
    try {
      const url = new URL(request.url)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http(s) URLs are allowed')
      const method = (request.method ?? 'GET').toUpperCase()
      if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method)) {
        throw new Error(`Unsupported HTTP method ${method}`)
      }
      if (request.body !== undefined && (method === 'GET' || method === 'HEAD')) {
        throw new Error(`HTTP ${method} cannot carry a body`)
      }
      if (request.body !== undefined && request.body.length > 2_000_000) throw new Error('Request body is too large')
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(request.headers ?? {})) {
        if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) throw new Error('Invalid request header')
        headers[name] = value
      }
      const timeout = Math.max(1_000, Math.min(request.timeoutMs ?? 30_000, 600_000))
      const timer = setTimeout(() => controller.abort(), timeout)
      try {
        const response = await fetchImpl(url.href, {
          method,
          headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          redirect: request.redirect ?? 'follow',
          signal: controller.signal
        })
        const responseHeaders: Record<string, string> = {}
        response.headers.forEach((value, name) => {
          if (name.toLowerCase() === 'set-cookie') return
          responseHeaders[name] = value
        })
        post({
          type: 'fetchHeaders',
          id,
          status: response.status,
          statusText: response.statusText,
          url: response.url || url.href,
          headers: responseHeaders
        })
        const maxBytes = 5 * 1024 * 1024
        let total = 0
        let truncated = false
        if (response.body !== null) {
          const reader = response.body.getReader()
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            total += value.byteLength
            if (total > maxBytes) {
              const keep = Math.max(0, maxBytes - (total - value.byteLength))
              if (keep > 0) post({ type: 'fetchChunk', id, chunkBase64: Buffer.from(value.slice(0, keep)).toString('base64') })
              truncated = true
              await reader.cancel().catch(() => undefined)
              break
            }
            if (value.byteLength > 0) {
              post({ type: 'fetchChunk', id, chunkBase64: Buffer.from(value).toString('base64') })
            }
          }
        }
        post({ type: 'fetchEnd', id, truncated })
      } finally {
        clearTimeout(timer)
      }
    } catch (error) {
      post({ type: 'fetchError', id, error: error instanceof Error ? error.message : String(error) })
    } finally {
      this.activeFetches.delete(id)
    }
  }

  private async runBrowserMethod(id: number, method: string, params: unknown, owner: string): Promise<void> {
    const args = (params ?? {}) as Record<string, unknown>
    // Resolve and refuse before presence or activity: a rejected call must not put a private tab's
    // id, url or title into the dock, and it must not claim the private tab is being driven. The one
    // resolved id is handed to the operation, so the guard and the call cannot disagree about the tab.
    let targetId: number | null
    try {
      assertCallerAllowed(owner)
      targetId = resolveToolTarget(method, args, this.browser, owner)
    } catch (error) {
      if (!isToolTargetRefusal(error)) throw error
      // The user-visible step is deliberately only the refusal itself. The agent gets the reason;
      // the dock never receives the rejected tab or any argument that could describe it.
      this.activity?.(
        'start',
        error.kind === 'private'
          ? 'private_tab_refused'
          : error.kind === 'access'
            ? 'tab_not_accessible'
            : 'no_tab_target',
        {},
        undefined
      )
      this.child?.postMessage({
        type: 'browserResult',
        id,
        outcome: { ok: false, error: errorMessage(error) }
      } satisfies MainToAgent)
      return
    }
    // This is the only place the main process learns that the agent is touching a particular tab, so it is
    // the only place a per-tab state can honestly start: the agent's own status is per message, and a message
    // is not a tab. While this call runs, that tab is what the agent is doing.
    const presenceId = targetId
    if (presenceId !== null) this.presence?.(presenceId, 'task:start')
    this.activity?.('start', method, params, undefined)
    // Provenance only, computed after the guard has already decided the target: it says whether the
    // caller named a tab or the tool fell back to the active one. It never picks a tab.
    const resolvedFrom = targetProvenance(args)
    try {
      const result = await this.executeBrowserMethod(method, args, targetId, owner, resolvedFrom)
      this.activity?.('end', method, params, result)
      if (presenceId !== null) this.presence?.(presenceId, 'task:finish')
      this.child?.postMessage({
        type: 'browserResult',
        id,
        outcome: { ok: true, result }
      } satisfies MainToAgent)
    } catch (error) {
      this.activity?.('end', method, params, null)
      // A failed call is `task:fail`, not silence: a tab stuck at running after an error is a page the user
      // cannot tell from one that is still working.
      if (presenceId !== null) this.presence?.(presenceId, 'task:fail')
      this.child?.postMessage({
        type: 'browserResult',
        id,
        outcome: { ok: false, error: errorMessage(error) }
      } satisfies MainToAgent)
    }
  }

  /** The page behind a resolved tab id. */
  private contentsOf(tabId: number): WebContents {
    return contentsOfHelper(this.browser.webContentsOf(tabId))
  }

  private async executeBrowserMethod(
    method: string,
    params: unknown,
    resolvedTarget: number | null | undefined,
    caller: string,
    resolvedFrom: 'given' | 'active-tab' = 'active-tab'
  ): Promise<unknown> {
    const args = (params ?? {}) as Record<string, unknown>
    // Direct callers resolve here; runBrowserMethod passes the one id it already resolved and guarded.
    assertCallerAllowed(caller)
    const targetId =
      resolvedTarget === undefined ? resolveToolTarget(method, args, this.browser, caller) : resolvedTarget
    switch (method) {
      case 'list_tabs':
        // Private tabs are not in the list at all: not filtered for display, but absent, because a list
        // that shows a private tab's title has already leaked the page. The agent is a separate process
        // with network access, so "the model can see it" is the same as "it left the machine".
        return this.browser
          .listTabs()
          .filter((tab) => tab.private !== true)
          .filter((tab) => this.browser.accessibleToCaller(caller, tab.id))
          .map((tab) => ({ ...tab, profile: tab.profileId ?? 'default' }))
      case 'read_tab':
        return { ...(await this.browser.readTab(targetId ?? undefined, optionalNumber(args.maxChars))), ...this.profileTag(targetId) }
      case 'screenshot_tab':
        return { ...(await this.browser.screenshotTab(targetId ?? undefined)), ...this.profileTag(targetId) }
      case 'open_tab': {
        const opened = await this.browser.openAgentTab(
          requiredString(args.url),
          optionalString(args.group) ?? 'Agent work',
          this.runProfile ?? undefined,
          caller
        )
        const contents = this.browser.webContentsOf(opened.id)
        if (contents !== null) this.watchDialogs(opened.id, contents)
        return opened
      }
      case 'navigate_tab':
        return this.browser.navigateAgentTab(requiredNumber(targetId), requiredString(args.url))
      case 'close_tab':
        return this.browser.closeAgentTab(requiredNumber(targetId))
      case 'list_media':
        return this.browser.mediaList(targetId ?? undefined)
      case 'download_video': {
        const quality =
          args.quality === '1080' || args.quality === '720' || args.quality === '480' || args.quality === 'audio'
            ? (args.quality as MediaQuality)
            : 'best'
        const itemId = optionalString(args.itemId)
        const url = optionalString(args.url)
        // A page with no media used to spend 51.7 s here and then answer nothing. The wait is inside
        // media.download (#84 narrows that path); this is the outer bound, so the model gets a
        // sentence instead of a dead request.
        //
        // The message must not say "aborted": this timer cannot cancel the probe, and claiming
        // otherwise would be the same lie as reporting an incomplete read as complete.
        const answered = await settleWithin(
          this.browser.mediaDownload(targetId ?? undefined, {
            ...(itemId !== undefined ? { itemId } : {}),
            ...(url !== undefined ? { url } : {}),
            quality
          }),
          EXPECT_MAX_TIMEOUT_MS
        )
        if (answered.timedOut) {
          throw new Error(
            `download_video 在 ${EXPECT_MAX_TIMEOUT_MS / 1000} s 内没有拿到结果；底层探测可能仍在跑。`
          )
        }
        return answered.value
      }
      case 'media': {
        const program = args.program
        if (program !== 'yt-dlp' && program !== 'ffmpeg' && program !== 'ffprobe') {
          throw new Error('media.program must be yt-dlp, ffmpeg or ffprobe.')
        }
        if (!Array.isArray(args.args) || !args.args.every((entry) => typeof entry === 'string')) {
          throw new Error('media.args must be an array of strings.')
        }
        const answered = await settleWithin(
          this.browser.mediaRun(targetId ?? undefined, program, args.args as string[]),
          EXPECT_MAX_TIMEOUT_MS
        )
        if (answered.timedOut) {
          throw new Error(
            `media ${program} 在 ${EXPECT_MAX_TIMEOUT_MS / 1000} s 内没有返回；进程可能仍在跑。`
          )
        }
        return answered.value
      }
      case 'confirm_action': {
        const detail = optionalString(args.detail)
        const recipient = optionalString(args.recipient)
        const message = optionalString(args.message)
        const amount = optionalString(args.amount)
        const merchant = optionalString(args.merchant)
        const item = optionalString(args.item)
        const details = Array.isArray(args.details)
          ? args.details.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
          : []
        const action = args.action === 'send' || args.action === 'post' || args.action === 'submit' || args.action === 'pay' || args.action === 'delete' || args.action === 'upload'
          ? args.action
          : 'submit'
        const url = optionalString(args.url)
        return this.browser.confirmAction({
          action,
          summary: requiredString(args.summary),
          ...(detail ? { detail } : {}),
          ...(targetId === null ? {} : { tabId: targetId }),
          ...(url ? { url } : {}),
          ...(recipient ? { recipient } : {}),
          ...(message ? { message } : {}),
          ...(amount ? { amount } : {}),
          ...(merchant ? { merchant } : {}),
          ...(item ? { item } : {}),
          ...(details.length > 0 ? { details } : {})
        })
      }
      case 'observe': {
        const tabId = requiredNumber(targetId)
        const contents = this.contentsOf(tabId)
        // Watching dialogs starts here rather than at tab creation: this is the first call that will
        // block on a dialog, and a listener per tab that the agent never observes is a listener nobody
        // asked for.
        this.watchDialogs(tabId, contents)
        const start = optionalNumber(args.start)
        const limit = optionalNumber(args.limit)
        const answer = await this.interaction.observe(tabId, contents, {
          ...(args.format === 'dom' ? { format: 'dom' as const } : {}),
          ...(start === undefined ? {} : { start }),
          ...(limit === undefined ? {} : { limit })
        })
        return { ...answer, dialogs: await this.dialogs.report(tabId) }
      }
      case 'act': {
        const tabId = requiredNumber(targetId)
        const action = args.action
        if (
          action !== 'click' && action !== 'fill' && action !== 'type' &&
          action !== 'press' && action !== 'scroll' && action !== 'select'
        ) {
          throw new Error('act.action 必须是 click / fill / type / press / scroll / select 之一。')
        }
        const ref = requiredString(args.ref)
        const value = optionalString(args.value)
        const key = optionalString(args.key)
        const dy = optionalNumber(args.dy)
        // The repeat window is keyed on what will be done, not on what was asked: a refused call never
        // happened, so only a dispatched one is recorded (see approvals.commit).
        const repeat = { tabId, ref, action, ...(value === undefined ? {} : { value }) }
        const throttle = approvals.check(repeat)
        if (!throttle.allowed) return { blocked: throttle.blocked, dialogs: await this.dialogs.report(tabId) }
        const contents = this.contentsOf(tabId)
        this.watchDialogs(tabId, contents)
        // The first gate has to answer before dispatch, because a click on a submit button submits the
        // form synchronously - a check afterwards would describe damage already done.
        if (action === 'click' || action === 'press') {
          const risk = await this.interaction.probe(tabId, contents, { ref, action })
          if (!risk.ok) {
            throw new Error(
              risk.problem === 'timeout'
                ? '没能确认这个控件会不会提交（页面 3 秒内没有回话）：这次没有派发任何动作。'
                : refProblemMessage(risk.problem as RefProblem, ref)
            )
          }
          if (risk.needsApproval === true) {
            // The token names the card, the card names the sentence. `approvalSummary` is that sentence
            // again: this is what stops a card approved for "send ¥100 to Li" being spent on a charge
            // button in the same tab (design §3.3, summaryHash).
            const summary = optionalString(args.approvalSummary)
            const decision = approvals.verify(args.approval, {
              tabId,
              kind: risk.reason === 'file-input' ? 'upload' : 'submit',
              summary: summary ?? ''
            })
            if (!decision.allowed) {
              // Actionable, not just honest: the usual cause is a summary that was paraphrased, so the
              // answer echoes what arrived and says exactly what to send instead. `blocked.reason` stays
              // the registry's own words - it is the sentence that names missing / expired / used.
              return {
                blocked: decision.blocked,
                needsApproval: true,
                reason: risk.reason,
                approvalSummary: summary ?? '',
                hint: '把确认卡上那句 summary 原样传进 approvalSummary：不能改写、不能截断，词句不同就是不同的动作。',
                dialogs: await this.dialogs.report(tabId)
              }
            }
          }
        }
        const answer = await this.interaction.act(
          tabId,
          contents,
          {
            ref,
            action,
            ...(value === undefined ? {} : { value }),
            ...(key === undefined ? {} : { key }),
            ...(dy === undefined ? {} : { dy })
          },
          (id) => networkSourceOf(this.browser, id),
          this.activeUserText === null ? {} : { userMessage: this.activeUserText }
        )
        approvals.commit(repeat)
        return { ...answer, dialogs: await this.dialogs.report(tabId) }
      }
      case 'expect': {
        const tabId = requiredNumber(targetId)
        const contents = this.contentsOf(tabId)
        this.watchDialogs(tabId, contents)
        const timeoutMs = optionalNumber(args.timeoutMs)
        const value = optionalString(args.value)
        const text = optionalString(args.text)
        const answer = await this.interaction.expect(tabId, contents, {
          ref: requiredString(args.ref),
          ...(value === undefined ? {} : { value }),
          ...(args.checked === true || args.checked === false ? { checked: args.checked } : {}),
          ...(args.enabled === true || args.enabled === false ? { enabled: args.enabled } : {}),
          ...(text === undefined ? {} : { text }),
          ...(timeoutMs === undefined ? {} : { timeoutMs })
        })
        return { ...answer, dialogs: await this.dialogs.report(tabId) }
      }
      case 'network_start': {
        const tabId = requiredNumber(targetId)
        return {
          ...this.browser.networkStart(tabId, optionalString(args.pattern)),
          resolvedFrom,
          windowKind: this.browser.windowKindOf(tabId)
        }
      }
      case 'list_requests': {
        const tabId = requiredNumber(targetId)
        return {
          ...this.browser.networkList(tabId, {
            filter: optionalString(args.filter),
            limit: optionalNumber(args.limit),
            afterSequence: optionalNumber(args.afterSequence)
          }),
          resolvedFrom,
          windowKind: this.browser.windowKindOf(tabId)
        }
      }
      case 'read_response': {
        const tabId = requiredNumber(targetId)
        const requested = optionalNumber(args.maxChars) ?? NETWORK_BODY_MAX
        return {
          ...(await this.browser.networkRead(
            tabId,
            requiredString(args.requestId),
            args.part === 'request' ? 'request' : 'response',
            Math.min(Math.max(1, Math.trunc(requested)), NETWORK_BODY_MAX)
          )),
          resolvedFrom,
          windowKind: this.browser.windowKindOf(tabId)
        }
      }
      default:
        throw new Error(`Unknown browser method: ${method}`)
    }
  }

  private providerLabel(): string {
    try {
      return new URL(this.settings.get().provider.baseUrl).hostname
    } catch {
      return 'custom endpoint'
    }
  }
}

/**
 * The tab's page, or a refusal.
 *
 * The guard has already decided this tab exists and is the caller's; a null here means it closed in the
 * microseconds since, which is a state the model has to hear about - not an empty page.
 */
function contentsOfHelper(contents: WebContents | null): WebContents {
  if (contents === null) throw new Error('这个标签已经关掉了：请先 list_tabs 看看还有哪些。')
  return contents
}

/**
 * Whether the caller named a tab, or the tool resolved one for it.
 *
 * Deliberately outside the switch: the static gate there forbids reading the tab argument, because a
 * branch that resolves its own target bypasses the private-tab guard. This reads nothing but the
 * presence of the argument, after that guard has already answered.
 */
function targetProvenance(args: Record<string, unknown>): 'given' | 'active-tab' {
  return typeof args.tabId === 'number' ? 'given' : 'active-tab'
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function requiredNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('A numeric tabId is required.')
  return value
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function requiredString(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('A non-empty string is required.')
  return value
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
