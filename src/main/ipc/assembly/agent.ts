/**
 * The agent IPC families, assembled in one place.
 *
 * The third of six subsystems (#114). These eight families all answer to the same process: the agent
 * host, the skills it records and replays, the MCP servers it talks to, the drafts it reads, the
 * provider settings that make it run, and the schedule that fires it. They share "what the agent is
 * doing", and none of them needs a tab beyond the sending window or a profile store of its own.
 *
 * Two of the fields are read per call and must stay that way:
 *   agent / activityRuntime / scheduled   module-level `let`s that bootstrap fills after `registerIpc()`
 *                                        runs, so a captured value would freeze `null`
 *   recordingWindows                     a live `Set` the recorder adds to and removes from; a copy
 *                                        would keep offering windows that already stopped recording
 *
 * `skills` used to be registered before `makeRootServices()` and now registers here, after the
 * window/tab assembly. That is a cross-family move only: no family registers another's channel, and
 * the registration dump for this cut is what proves the set and each family's internal order held.
 */

import type { ActivityRuntime } from '../../activity-runtime'
import type { AgentHost } from '../../agent-host'
import type { AgentRunTracker } from '../../agent-run'
import type { BrowserRouter } from '../../browser-router'
import type { BrowserManager } from '../../browser-manager'
import type { RunTabsOffer } from '../../../shared/agent-run-tabs'
import type { ScheduledStore } from '../../scheduled-store'
import type { SkillMarket } from '../../skill-market'
import type { SkillRecorderSession } from '../../skill-record-session'
import type { SkillSuggestions } from '../../skill-suggestions'
import type { SkillsStore } from '../../skills-store'
import type { SettingsStore } from '../../settings-store'
import type { WindowContext } from '../../window/create'
import { registerAgentIpc } from '../agent'
import { registerAgentOfferIpc } from '../agent-offer'
import { registerAgentPresenceIpc } from '../agent-presence'
import { registerDraftIpc } from '../draft'
import { registerMcpIpc } from '../mcp'
import { registerRepeatableTasksIpc } from '../repeatable'
import { registerScheduledIpc } from '../scheduled'
import { registerSettingsAgentIpc } from '../settings-agent'
import { registerSkillsIpc } from '../skills'
import type { RootServices } from '../root-services'

export interface AgentDeps {
  /** The skills library, read per call: null until bootstrap has opened it. */
  readonly skills: () => SkillsStore | null
  /** The in-flight recording, read per call. */
  readonly recorder: () => SkillRecorderSession | null
  /** The windows a recording is allowed to offer, live rather than copied. */
  readonly recordingWindows: () => Set<BrowserManager>
  /** The running agent, read per call. */
  readonly agent: () => AgentHost | null
  /** Skill suggestions built from past runs, read per call. */
  readonly suggestions: () => SkillSuggestions | null
  /** The skill market, read per call. */
  readonly market: () => SkillMarket | null
  /** Settings, for the language and the skills switches. */
  readonly settings: () => SettingsStore | null
  /** The sending window's context, for recording and selection work. */
  readonly contextOfEvent: (event: Electron.IpcMainInvokeEvent) => WindowContext | null
  /** Sends an event to every window. */
  readonly broadcast: (event: unknown) => void
  /** The user-data directory, read per call: `app.getPath` is only valid after ready. */
  readonly userDataDir: () => string
  /** The router that can settle tab ownership after a stop. */
  readonly browserRouter: () => BrowserRouter | null
  /** Restores the owners of tabs that came back with a window. */
  readonly reconcileRestoredTabOwners: () => Promise<void>
  /** The run-tabs offer in flight, read per call. */
  readonly runTabsOffer: () => RunTabsOffer | null
  /** Replaces the run-tabs offer. */
  readonly setRunTabsOffer: (offer: RunTabsOffer | null) => void
  /** The run tracker every agent start is recorded against. */
  readonly agentRun: AgentRunTracker
  /** Electron's `app`, narrowed to `getPath` for the draft media directory. */
  readonly app: Pick<Electron.App, 'getPath'>
  /** The runtime whose model list changes when the provider does. */
  readonly activityRuntime: () => ActivityRuntime | null
  /** The scheduled-task store, read per call. */
  readonly scheduled: () => ScheduledStore | null
}

export function assembleAgent(root: RootServices, deps: AgentDeps): void {
  registerSkillsIpc({
    skills: deps.skills,
    recorder: deps.recorder,
    recordingWindows: deps.recordingWindows,
    agent: deps.agent,
    suggestions: deps.suggestions,
    market: deps.market,
    settings: deps.settings,
    contextOfEvent: deps.contextOfEvent,
    broadcast: deps.broadcast,
    userDataDir: deps.userDataDir
  })

  registerAgentIpc({
    agent: deps.agent,
    browserFor: root.browserFor,
    browserRouter: deps.browserRouter,
    settings: deps.settings,
    broadcast: deps.broadcast,
    userDataDir: deps.userDataDir,
    reconcileRestoredTabOwners: deps.reconcileRestoredTabOwners,
    setRunTabsOffer: deps.setRunTabsOffer,
    agentRun: deps.agentRun
  })

  registerMcpIpc({ agent: deps.agent })
  registerDraftIpc({ app: deps.app })
  registerAgentPresenceIpc({ browserFor: root.browserFor })
  registerAgentOfferIpc({
    runTabsOffer: deps.runTabsOffer,
    setRunTabsOffer: deps.setRunTabsOffer,
    browserRouter: deps.browserRouter
  })
  registerSettingsAgentIpc({ settings: deps.settings, agent: deps.agent, activityRuntime: deps.activityRuntime })
  registerScheduledIpc({ scheduled: deps.scheduled })
  registerRepeatableTasksIpc({ agent: deps.agent, userDataDir: deps.userDataDir })
}
