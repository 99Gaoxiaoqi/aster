import { create } from 'zustand'
import type { AgentState, ChatSummary, PermissionCard, TabInfo } from '../../shared/types'
import type { PublicSettings } from './bridge'

interface ShellStore {
  tabs: TabInfo[]
  activeId: number | null
  maximized: boolean
  agentOpen: boolean
  settingsOpen: boolean
  chatListOpen: boolean
  settings: PublicSettings | null
  chats: ChatSummary[]
  permission: PermissionCard | null
  agent: AgentState
  setTabs: (tabs: TabInfo[], activeId: number | null) => void
  setAgent: (state: AgentState) => void
  setSettings: (settings: PublicSettings) => void
  setChats: (chats: ChatSummary[]) => void
  setPermission: (permission: PermissionCard | null) => void
  setMaximized: (maximized: boolean) => void
  setAgentOpen: (open: boolean) => void
  setSettingsOpen: (open: boolean) => void
  setChatListOpen: (open: boolean) => void
}

const emptyAgent: AgentState = {
  status: 'idle',
  configured: false,
  providerLabel: '',
  model: '',
  messages: []
}

export const useShell = create<ShellStore>((set) => ({
  tabs: [],
  activeId: null,
  maximized: false,
  agentOpen: true,
  settingsOpen: false,
  chatListOpen: false,
  settings: null,
  chats: [],
  permission: null,
  agent: emptyAgent,
  setTabs: (tabs, activeId) => set({ tabs, activeId }),
  setAgent: (agent) => set({ agent }),
  setSettings: (settings) => set({ settings }),
  setChats: (chats) => set({ chats }),
  setPermission: (permission) => set({ permission }),
  setMaximized: (maximized) => set({ maximized }),
  setAgentOpen: (agentOpen) => set({ agentOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setChatListOpen: (chatListOpen) => set({ chatListOpen })
}))
