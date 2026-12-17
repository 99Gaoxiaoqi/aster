/**
 * The settings writes whose effect is "the agent process must hear this now".
 *
 * Owns: three of the nine `aster:settings:*` channels - saveProvider, agentModels, siteLearning. They
 * are a family of their own because what makes them non-trivial is not what they store but who they
 * then tell: the agent process holds the provider, the model choices and the site-learning switch, and
 * it reads them at run boundaries, so a write that only reached the file would take effect one run
 * (or one provider change) late.
 *
 * Does not own: the stored settings themselves (`settings-store.ts`), what the agent does with them
 * (`agent-host.ts`), or the activity runtime's retry policy (`activity-runtime.ts`). Each handler is
 * `store the write, then hand the agent the provider it now has`, and the comments that make the
 * timing legible moved with them verbatim.
 *
 * The known cost, written down rather than hidden: the three side effects have the same shape
 * ("a settings write that must immediately tell someone"), and they now sit in a different file from
 * the two that must tell the *shell* (`settings.ts`). Putting the announcement rule in one place is a
 * separate card - it has its own criteria (which side effects must ride in the same write, and what
 * happens when one fails), and mixing that rule change into a move is exactly what makes a failure
 * unattributable.
 *
 * Why these three fields come through the door: all three are module-level `let`s assigned during
 * bootstrap (`agent` before the first window, `settings` once the file is open, `activityRuntime` with
 * the activity service), so each is a getter - a value captured at registration would freeze whatever
 * existed then.
 *
 * Registration: called from inside `registerIpc()` where these handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { AgentModelsSettings, ProviderConfig } from '../../shared/types'
import type { ActivityRuntime } from '../activity-runtime'
import type { AgentHost } from '../agent-host'
import type { SettingsStore } from '../settings-store'

export interface SettingsAgentIpcDeps {
  /** The settings store, read per call: null until bootstrap has opened the file. */
  settings: () => SettingsStore | null
  /** The agent process, read per call: it may be restarting as the write lands. */
  agent: () => AgentHost | null
  /** The activity runtime; a model choice is the moment a blocked run can be retried. */
  activityRuntime: () => ActivityRuntime | null
}

export function registerSettingsAgentIpc(deps: SettingsAgentIpcDeps): void {
handleIpc('aster:settings:saveProvider', ['shell'], (_event, provider: ProviderConfig) => {
  deps.settings()?.setProvider(provider)
  void deps.agent()?.configure(provider).catch(() => undefined)
  return deps.settings()?.publicPath()
})
handleIpc('aster:settings:agentModels', ['shell'], (_event, patch: Partial<AgentModelsSettings>) => {
  const kept = deps.settings()?.setAgentModels(patch) ?? null
  // The agent process holds the choices, so a save must reach it now rather than on the next
  // provider change - the next skill save is exactly the turn the choice was made for.
  const store = deps.settings()
  if (kept !== null && store !== null) void deps.agent()?.configure(store.get().provider).catch(() => undefined)
  // A block may have failed because no model was set up; a choice is the moment to try again.
  deps.activityRuntime()?.modelsChanged()
  return kept
})
handleIpc('aster:settings:siteLearning', ['shell'], (_event, on: boolean) => {
  const kept = deps.settings()?.setSiteLearning(on === true) ?? false
  // The agent process decides after a run, so the switch has to reach it before the next one ends.
  const store = deps.settings()
  if (store !== null) void deps.agent()?.configure(store.get().provider).catch(() => undefined)
  return kept
})
}
