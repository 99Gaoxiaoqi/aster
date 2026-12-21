/**
 * The message protocol between the main process and the agent utility process.
 *
 * It lives in `shared/` because two files speak it and, until now, each kept its own copy: the agent
 * side (`agent/index.ts`) declared the whole union while the main side (`main/agent-host.ts`)
 * declared a subset. A subset is not a contract - it is a copy that stops agreeing, and it already
 * had: the main side was missing `switchEngine`, `sendNow` and `organizeTabs` while shipping all
 * three, so "add a method and forget the other file" had happened once before this file existed.
 *
 * What is here and what is deliberately not:
 *
 *   * `MainToAgent` / `AgentToMain` / `RpcOutcome` - the wire, single source.
 *   * `AgentConfiguration` - the `configure` payload as it arrives. The main process builds it from
 *     `AgentConfig` (`main/agent-host.ts`), which is a different type on purpose: that one is fully
 *     resolved and required, this one is the shape that crosses the process boundary and may omit
 *     what the agent should default. Merging the two would move the defaulting decision, so they
 *     stay apart; only the wire half lives here.
 *
 * No Electron type may enter this file: `agent/index.ts` is bundled for a utility process, and an
 * `electron` import here would make the protocol unusable from the side that has no `app` object.
 */
import type {
  AgentMessage,
  AgentModelsSettings,
  AgentState,
  EngineModelMap,
  PromptRequest,
  ProviderConfig
} from './types'
import type { SearchConfig } from './search'
import type { SelectionTaskRequest } from './selection-card'
import type { SkillSchedule } from './skill-file'
import type { BrowserNote } from './browser-note'

export type RpcOutcome = { ok: true; result: unknown } | { ok: false; error: string }

/** One HTTP(S) request the agent utility process needs the main process's Chromium network stack to send. */
export interface AgentFetchRequest {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  redirect?: 'follow' | 'manual'
}

export type AgentFetchOutcome =
  | {
      ok: true
      status: number
      statusText: string
      url: string
      headers: Record<string, string>
      bodyBase64: string
      truncated: boolean
    }
  | { ok: false; error: string }

/** The `configure` payload as it crosses the boundary; everything but the paths may be absent. */
export interface AgentConfiguration {
  provider: ProviderConfig
  skillsDirectory: string
  chatsDirectory: string
  /** Where `mcp.json` lives; absent means no external servers. */
  mcpConfigPath?: string
  /** Which engine and model non-conversation jobs use; empty strings follow the conversation. */
  agentModels?: AgentModelsSettings
  /** The engine new chats start on; `''` keeps inheriting the open conversation's pair. */
  defaultEngine?: string
  /** The model each engine was last used with; a new chat on the default engine starts with it. */
  engineModels?: EngineModelMap
  /** Whether a finished run teaches site notes; absent means on. */
  siteLearning?: boolean
  /** The chosen search service and its key; absent means the agent offers no `web_search` tool. */
  search?: SearchConfig
  cliRuntimeDirectory?: string
  cliBridgePath?: string
  cliExecPath?: string
}

export type MainToAgent =
  | { type: 'call'; id: number; method: 'configure'; params: AgentConfiguration }
  | { type: 'call'; id: number; method: 'prompt'; params: PromptRequest }
  | { type: 'call'; id: number; method: 'stop'; params: undefined }
  | { type: 'call'; id: number; method: 'stopSubagent'; params: { callId: string; index: number } }
  | { type: 'call'; id: number; method: 'switchEngine'; params: { engineId: string; model: string; effort?: string | null } }
  | { type: 'call'; id: number; method: 'sendNow'; params: { id: string } }
  | { type: 'call'; id: number; method: 'queueRemove'; params: { id: string } }
  | { type: 'call'; id: number; method: 'retry'; params: undefined }
  | { type: 'call'; id: number; method: 'state'; params: undefined }
  | { type: 'call'; id: number; method: 'note'; params: { note: BrowserNote } }
  | { type: 'call'; id: number; method: 'chats'; params: undefined }
  | { type: 'call'; id: number; method: 'tabOwners'; params: undefined }
  | { type: 'call'; id: number; method: 'refreshEngines'; params: undefined }
  | { type: 'call'; id: number; method: 'chatNew'; params: undefined }
  | { type: 'call'; id: number; method: 'chatOpen'; params: { id: string } }
  | { type: 'call'; id: number; method: 'chatRename'; params: { id: string; name: string } }
  | { type: 'call'; id: number; method: 'chatDelete'; params: { id: string } }
  | { type: 'call'; id: number; method: 'chatBranch'; params: { messageId: string; chatId?: string } }
  | { type: 'call'; id: number; method: 'writeSkill'; params: { chatId: string; schedule?: SkillSchedule } }
  | {
      type: 'call'
      id: number
      method: 'offerSkill'
      params: { text: string; site?: string; count: number; chats: string[]; schedule?: SkillSchedule }
    }
  | {
      type: 'call'
      id: number
      method: 'activityInterpret'
      params: { system: string; prompt: string; maxTokens: number }
    }
  | { type: 'call'; id: number; method: 'organizeTabs'; params: { system: string; prompt: string } }
  | { type: 'call'; id: number; method: 'selectionTurn'; params: SelectionTaskRequest }
  | { type: 'call'; id: number; method: 'answerSkill'; params: { messageId: string; answer: string } }
  | { type: 'call'; id: number; method: 'editSkill'; params: { messageId: string; content: string } }
  | { type: 'call'; id: number; method: 'undoSkill'; params: { messageId: string } }
  | { type: 'call'; id: number; method: 'stopSkillRuns'; params: { name: string } }
  | { type: 'call'; id: number; method: 'mcpStates'; params: undefined }
  | { type: 'call'; id: number; method: 'mcpReload'; params: undefined }
  | { type: 'browserResult'; id: number; outcome: RpcOutcome }
  | { type: 'fetchResult'; id: number; outcome: AgentFetchOutcome }
  | {
      type: 'fetchHeaders'
      id: number
      status: number
      statusText: string
      url: string
      headers: Record<string, string>
    }
  | { type: 'fetchChunk'; id: number; chunkBase64: string }
  | { type: 'fetchEnd'; id: number; truncated: boolean }
  | { type: 'fetchError'; id: number; error: string }
  | { type: 'fetchBridge' }

export type AgentToMain =
  | { type: 'result'; id: number; outcome: RpcOutcome }
  | { type: 'browser'; id: number; method: string; params: unknown; owner?: string }
  | { type: 'fetch'; id: number; request: AgentFetchRequest }
  | { type: 'fetchAbort'; id: number }
  | { type: 'event'; event: { type: 'agent'; state: AgentState } }
  | { type: 'event'; event: { type: 'agentMessage'; chatId: string; message: AgentMessage; revision: number } }

/** The method literals a `call` may carry, derived so a new one cannot be added in one place only. */
export type AgentCallMethod = Extract<MainToAgent, { type: 'call' }>['method']
