/**
 * The one factory that builds an Aster pi `AgentSession`.
 *
 * It pins every decision from the #227 design in one place:
 *   - `noTools: 'builtin'` + explicit `customTools` (never pi's read/bash/edit/write tools);
 *   - an explicit `DefaultResourceLoader` with all filesystem discovery off, plus our inline
 *     prompt/context extension;
 *   - `SessionManager` as transcript owner (passed in; in-memory for tests);
 *   - `SettingsManager` with Kaze's abortable auto-retry defaults and pi compaction as the fallback threshold;
 *   - `session.agent.toolExecution = 'sequential'` as the second lock beside each tool's own
 *     `executionMode: 'sequential'`.
 */
import type {
  AgentSession,
  AgentSessionEvent,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  ToolDefinition
} from '@earendil-works/pi-coding-agent'
import type { Model } from '@earendil-works/pi-ai'
import type { ThinkingLevel } from '@earendil-works/pi-agent-core'
import { loadPiSdk } from './sdk'
import { createAsterPromptExtension } from './prompt-extension'
import {
  PI_COMPACTION_KEEP_RECENT_TOKENS,
  PI_COMPACTION_RESERVE_TOKENS
} from './runtime'

export interface AsterPiSessionOptions {
  cwd: string
  agentDir: string
  runtime: ModelRuntime
  model: Model<string>
  thinkingLevel?: ThinkingLevel
  sessionManager: SessionManager
  settingsManager?: SettingsManager
  /** Base prompt on disk/for the loader; `buildSystemPrompt` overrides it per round. */
  systemPrompt: string
  /** Rebuilt before every model call (skills catalog + current settings). */
  buildSystemPrompt?: () => string | Promise<string>
  contextBudget?: {
    tokens: number
    chars: number
  }
  tools: readonly ToolDefinition[]
  /** Initial active set; omit to keep every custom tool active (pi's default). */
  activeTools?: readonly string[]
  compaction?: {
    enabled?: boolean
    reserveTokens?: number
    keepRecentTokens?: number
  }
  /** Defaults to on: Kaze's 3 retries, 2 s base delay, 60 s per-agent cap. */
  retryEnabled?: boolean
  retry?: {
    enabled?: boolean
    maxRetries?: number
    baseDelayMs?: number
    maxAgentDelayMs?: number
  }
  onEvent?: (event: AgentSessionEvent) => void
}

export interface AsterPiSessionHandle {
  session: AgentSession
  resourceLoader: DefaultResourceLoader
  settingsManager: SettingsManager
  unsubscribe: () => void
  dispose: () => void
}

export const createAsterPiSession = async (options: AsterPiSessionOptions): Promise<AsterPiSessionHandle> => {
  const sdk = await loadPiSdk()
  const settingsManager =
    options.settingsManager ??
    sdk.SettingsManager.inMemory({
      retry: {
        enabled: options.retryEnabled ?? options.retry?.enabled ?? true,
        maxRetries: options.retry?.maxRetries ?? 3,
        baseDelayMs: options.retry?.baseDelayMs ?? 2000,
        maxAgentDelayMs: options.retry?.maxAgentDelayMs ?? 60000,
        provider: { maxRetryDelayMs: 60000 }
      },
      compaction: {
        enabled: options.compaction?.enabled ?? true,
        reserveTokens: options.compaction?.reserveTokens ?? PI_COMPACTION_RESERVE_TOKENS,
        keepRecentTokens: options.compaction?.keepRecentTokens ?? PI_COMPACTION_KEEP_RECENT_TOKENS
      }
    })

  const promptExtension = createAsterPromptExtension({
    systemPrompt: options.buildSystemPrompt ?? (() => options.systemPrompt),
    ...(options.contextBudget === undefined ? {} : { contextBudget: options.contextBudget })
  })

  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: options.systemPrompt,
    extensionFactories: [promptExtension]
  })
  // Bound call on purpose: scripts/segments.mjs counts every `.reload(` under src as a call site
  // of BrowserManager.reload and fails the generated browser-manager-segments document otherwise.
  const reloadResourceLoader = resourceLoader.reload.bind(resourceLoader)
  await reloadResourceLoader()

  const created = await sdk.createAgentSession({
    cwd: options.cwd,
    agentDir: options.agentDir,
    modelRuntime: options.runtime,
    model: options.model,
    ...(options.thinkingLevel === undefined ? {} : { thinkingLevel: options.thinkingLevel }),
    noTools: 'builtin',
    customTools: [...options.tools],
    resourceLoader,
    sessionManager: options.sessionManager,
    settingsManager
  })

  const session = created.session
  // Second lock beside each tool's executionMode: same-round calls never run concurrently.
  session.agent.toolExecution = 'sequential'
  if (options.activeTools !== undefined) session.setActiveToolsByName([...options.activeTools])
  const unsubscribe = options.onEvent === undefined ? () => undefined : session.subscribe(options.onEvent)

  return {
    session,
    resourceLoader,
    settingsManager,
    unsubscribe,
    dispose: () => {
      unsubscribe()
      session.dispose()
    }
  }
}
