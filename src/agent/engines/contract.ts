/**
 * The contract the runners implement and the assembler calls.
 *
 * This file exists to break a cycle: `engines/{cli,pi,direct}.ts` needed these types from `engine.ts`,
 * and `engine.ts` needs those files to build the set - so the types came back around. The contract is
 * the part both sides own, so it lives where neither side is: adding a runner now touches the new file
 * and one registration point, not four files and two import paths that point at each other.
 *
 * Types only. A runtime value here would rebuild the cycle the moment a runner imported it.
 */
import type { EngineFacts, EngineInfo, EngineModelInfo } from '../../shared/engines'
import type { StoredWireMessage } from '../chat-store'

export interface ToolFunctionSpec {
  name: string
  description: string
  parameters: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
    additionalProperties: false
  }
}

export interface PendingToolCall {
  id: string
  name: string
  arguments: string
}

export interface EngineTurnRequest {
  history: readonly StoredWireMessage[]
  systemPrompt: string
  tools: readonly ToolFunctionSpec[]
  model: string
  /**
   * The conversation this turn belongs to. A runner that keeps state across turns (a CLI session)
   * needs a stable key; the others ignore it.
   */
  conversationId: string
  /** Already negotiated against this model's declaration; null means no effort parameter. */
  effort: string | null
  budgetTokens: number
  /** Characters this turn may send, at most. Trimmed with `budgetTokens`; omitted means the default. */
  budgetChars?: number
  signal: AbortSignal
  onText: (delta: string) => void
}

export interface EngineTurnResult {
  content: string
  toolCalls: PendingToolCall[]
  startedAt: number
}

export interface AgentEngine {
  readonly id: string
  completeTurn(request: EngineTurnRequest): Promise<EngineTurnResult>
  /**
   * The models this runner can point at right now. Called after a conversation is configured; the
   * configured model is always included, so a provider that cannot list models costs nothing.
   */
  listModels(): Promise<readonly EngineModelInfo[]>
}

export interface EngineSet {
  engines: Map<string, AgentEngine>
  catalog: EngineInfo[]
  /** The static half the catalog is rebuilt from when discovery answers. */
  facts: EngineFacts
}

/** Durable mapping from a chat and engine to that CLI's native session id. */
export interface CliNativeSessionStore {
  read(engineId: string, conversationId: string): string | undefined
  write(engineId: string, conversationId: string, sessionId: string): void
  forget(engineId: string, conversationId: string): void
}

/** What the CLI runners need from the agent process to expose its tools over MCP. */
export interface CliHost {
  tools: readonly ToolFunctionSpec[]
  /** The tools the turn currently running may execute; the endpoint enforces it per call. */
  allowedTools(): readonly string[]
  setAllowedTools(names: readonly string[]): void
  call(name: string, args: Record<string, unknown>): Promise<unknown>
  /** Where the MCP config files and the bridge script live. */
  runtimeDirectory: string
  bridgePath: string
  execPath: string
  platform: NodeJS.Platform
  /** Optional durable storage for CLI-native conversation ids. */
  nativeSessions?: CliNativeSessionStore
}