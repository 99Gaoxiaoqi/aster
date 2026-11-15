export type ProviderProtocol = 'openai-chat' | 'anthropic-messages'

export interface ProviderConfig {
  baseUrl: string
  apiKey: string
  model: string
  protocol: ProviderProtocol
}

export interface Settings {
  provider: ProviderConfig
  restoreSession: boolean
  agentTabLimit: number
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
  group: string
  color: string
  crashed: boolean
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
}

export interface AgentToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export type AgentMessageStatus = 'running' | 'done' | 'error' | 'stopped'

export interface AgentMessage {
  id: string
  role: 'user' | 'assistant' | 'tool'
  text: string
  /** Present for tool messages. */
  toolName?: string
  args?: unknown
  result?: unknown
  status?: AgentMessageStatus
  startedAt: number
  endedAt?: number
}

export interface ChatSummary {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  messageCount: number
  preview?: string
}

export type AgentRunStatus = 'idle' | 'starting' | 'running' | 'error'

export interface AgentState {
  status: AgentRunStatus
  configured: boolean
  providerLabel: string
  model: string
  chatId?: string
  chatName?: string
  error?: string
  messages: AgentMessage[]
}

export interface PromptRequest {
  text: string
  activeTabId?: number
}

/** Events main relays to the shell. */
export type AsterEvent =
  | { type: 'tabs'; tabs: TabInfo[]; activeId: number | null }
  | { type: 'agent'; state: AgentState }
  | { type: 'settings'; settings: Omit<Settings, 'provider'> & { provider: Omit<ProviderConfig, 'apiKey'> & { hasKey: boolean } } }

export type BrowserApiMethodName =
  | 'list_tabs'
  | 'read_tab'
  | 'screenshot_tab'
  | 'open_tab'
  | 'navigate_tab'
  | 'close_tab'
  | 'confirm_action'

export interface ConfirmActionRequest {
  summary: string
  detail?: string
  destructive?: boolean
}
