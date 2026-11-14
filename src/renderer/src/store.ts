import { create } from 'zustand'
import type { AgentState, TabInfo } from '../../shared/types'
import type { PublicSettings } from './bridge'

interface ShellStore {
  tabs: TabInfo[]
  activeId: number | null
  maximized: boolean
  agentOpen: boolean
  settingsOpen: boolean
  settings: PublicSettings | null
  agent: AgentState
  setTabs: (tabs: TabInfo[], activeId: number | null) => void
  setAgent: (state: AgentState) => void
  setSettings: (settings: PublicSettings) => void
  setMaximized: (maximized: boolean) => void
  setAgentOpen: (open: boolean) => void
  setSettingsOpen: (open: boolean) => void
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
  settings: null,
  agent: emptyAgent,
  setTabs: (tabs, activeId) => set({ tabs, activeId }),
  setAgent: (agent) => set({ agent }),
  setSettings: (settings) => set({ settings }),
  setMaximized: (maximized) => set({ maximized }),
  setAgentOpen: (agentOpen) => set({ agentOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen })
}))
