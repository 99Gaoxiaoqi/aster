import type {
  AgentState,
  AsterEvent,
  ChatSummary,
  ConfirmAction,
  ConfirmActionResult,
  CreateTabOptions,
  PermissionCard,
  PromptRequest,
  ProviderConfig,
  Rect,
  TabInfo
} from '../../shared/types'

export interface PublicSettings {
  restoreSession: boolean
  agentTabLimit: number
  provider: {
    baseUrl: string
    model: string
    protocol: 'openai-chat' | 'anthropic-messages'
    hasKey: boolean
  }
}

export type ShellEvent = AsterEvent

export interface AsterApi {
  window: {
    minimize: () => Promise<void>
    maximize: () => Promise<boolean>
    close: () => Promise<void>
    isMaximized: () => Promise<boolean>
  }
  tabs: {
    list: () => Promise<TabInfo[]>
    create: (options?: CreateTabOptions) => Promise<TabInfo>
    activate: (id: number) => Promise<unknown>
    close: (id: number) => Promise<unknown>
    navigate: (id: number | undefined, input: string) => Promise<unknown>
    back: (id?: number) => Promise<unknown>
    forward: (id?: number) => Promise<unknown>
    reload: (id?: number) => Promise<unknown>
    stop: (id?: number) => Promise<unknown>
    /** Take an agent-opened page over from the agent: the agent can no longer drive it. */
    takeOver: (id: number) => Promise<TabInfo>
    /** Give a page back to the agent after a take-over. */
    handBack: (id: number) => Promise<TabInfo>
  }
  layout: {
    setContentBounds: (bounds: Rect) => Promise<unknown>
  }
  agent: {
    prompt: (request: PromptRequest) => Promise<{ accepted?: boolean }>
    stop: () => Promise<unknown>
    state: () => Promise<AgentState>
    chats: () => Promise<ChatSummary[]>
    chatNew: () => Promise<AgentState>
    chatOpen: (id: string) => Promise<AgentState>
    chatRename: (id: string, name: string) => Promise<AgentState>
    chatDelete: (id: string) => Promise<AgentState>
  }
  settings: {
    get: () => Promise<PublicSettings>
    saveProvider: (provider: ProviderConfig) => Promise<PublicSettings>
  }
  permission: {
    respond: (id: string, allowed: boolean, remember: boolean) => Promise<boolean>
    list: () => Promise<Array<{ origin: string; action: ConfirmAction; updatedAt: number }>>
    forget: (origin: string, action: ConfirmAction) => Promise<void>
  }
  history: {
    list: (options?: { query?: string; limit?: number }) => Promise<Array<{ id: string; title: string; url: string; visitedAt: number }>>
  }
  skills: {
    list: () => Promise<Array<{ name: string; file: string; updatedAt: number }>>
    read: (name: string) => Promise<string>
    save: (name: string, content: string) => Promise<{ name: string; file: string; updatedAt: number }>
  }
  onEvent: (listener: (event: ShellEvent) => void) => () => void
}

declare global {
  interface Window {
    aster: AsterApi
  }
}

export {}
