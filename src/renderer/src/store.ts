import { create } from 'zustand'
import type { AgentState, ChatSummary, PermissionCard, TabInfo } from '../../shared/types'
import type { PublicSettings } from './bridge'

export type TabOwnership = 'user' | 'agent'

/** Per-tab take-over state. Kept beside `tabs` rather than on TabInfo because it is
 *  renderer-local: it must survive until main reports the new ownership back. */
export interface TabAccess {
  ownership: TabOwnership
  busy: boolean
  error: string | null
}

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
  tabAccess: Record<number, TabAccess>
  setTabAccess: (id: number, patch: Partial<TabAccess>) => void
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

/** Ownership of a tab, in priority order:
 *  1. what this renderer already knows (a take-over it just performed),
 *  2. what main declared on TabInfo (`ownership`, once the main side fills it in),
 *  3. the fallback: a tab an agent opened belongs to the agent until taken over.
 * Step 3 is why (2) can stay optional — the renderer and main sides land independently,
 * and the UI is correct in both states without either side waiting for the other. */
export function resolveOwnership(tab: TabInfo, access?: TabAccess): TabOwnership {
  if (access) return access.ownership
  const declared = (tab as { ownership?: TabOwnership }).ownership
  return declared ?? (tab.agent ? 'agent' : 'user')
}

function initialAccess(tabs: TabInfo[], id: number, map: Record<number, TabAccess>): TabAccess {
  const existing = map[id]
  if (existing) return existing
  const tab = tabs.find((item) => item.id === id)
  return { ownership: tab ? resolveOwnership(tab) : 'agent', busy: false, error: null }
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
  tabAccess: {},
  setTabAccess: (id, patch) =>
    set((state) => ({
      tabAccess: { ...state.tabAccess, [id]: { ...initialAccess(state.tabs, id, state.tabAccess), ...patch } }
    })),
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
