/**
 * The run-tab offer IPC family: the tabs the last run opened, and what the reply does with them.
 *
 * Owns: `aster:agent:runTabs`, `closeRunTabs`, `keepRunTabs` - three channels. They keep the
 * `aster:agent:` prefix by history; their owner is the offer (`runTabsOffer` + `setRunTabsOffer`), not
 * the agent host, which is why they live here and not in `ipc/agent.ts`.
 *
 * Why these three fields come through the door - another "one `let`, two doors":
 *   runTabsOffer / setRunTabsOffer
 *       the offer is a module-level `let` in the composition root because the run itself sets it
 *       (`setRunTabsOffer` is called when a run finishes, before any reply exists). The family gets a
 *       getter and the one setter, so the root stays the only writer.
 *   browserRouter
 *       a module-level `let`; closing the offer's tabs is a router operation
 *
 * `setRunTabsOffer(null)` in both reply paths is the point: the offer is consumed exactly once, so a
 * double click on "keep" cannot restore tabs a second time.
 *
 * Registration: called from inside `registerIpc()` where these three handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { RunTabsOffer } from '../../shared/agent-run-tabs'
import type { BrowserRouter } from '../browser-router'

export interface AgentOfferIpcDeps {
  /** The offer the last run left, or null. */
  runTabsOffer: () => RunTabsOffer | null
  /** The one write door: the root stays the owner of the variable. */
  setRunTabsOffer: (offer: RunTabsOffer | null) => void
  /** The router that can close the offered tabs. */
  browserRouter: () => BrowserRouter | null
}

export function registerAgentOfferIpc(deps: AgentOfferIpcDeps): void {
handleIpc('aster:agent:runTabs', ['shell'], () => deps.runTabsOffer())

handleIpc('aster:agent:closeRunTabs', ['shell'], (_event, replyId: string) => {
  const offer = deps.runTabsOffer()
  if (offer === null || offer.replyId !== replyId) return { closed: 0, restorable: [] }
  deps.setRunTabsOffer(null)
  return deps.browserRouter()?.closeRunTabs(offer.tabIds) ?? { closed: 0, restorable: [] }
})

handleIpc('aster:agent:keepRunTabs', ['shell'], (_event, replyId: string) => {
  // One read into a local: the null check and the id comparison must see the same offer.
  const offer = deps.runTabsOffer()
  if (offer === null || offer.replyId !== replyId) return false
  deps.setRunTabsOffer(null)
  return true
})
}
