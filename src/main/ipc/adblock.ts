/**
 * The ad-blocking IPC family: the switch, the rules, the per-site allowance and the subscription lists.
 *
 * Owns: `aster:adblock:*` - state, setEnabled, addRule, removeRule, setSiteAllowed, setList,
 * refreshLists. Every one of them answers with the whole state, because the page draws one report and
 * a partial answer would make it reassemble what main already knows.
 *
 * Does not own: what a rule matches, how a list is fetched, or where the block counts come from
 * (`adblock-store.ts`, `adblock-subscriptions.ts`). `adblockState` moved here with the handlers: it is
 * the assembly of the four sources (the store, the total, the subscription report), and it used to be a
 * local const inside `registerIpc()`. Its three reads are the door fields below - nothing is recomputed.
 *
 * Two details that are easy to lose in a move, and are therefore written down here:
 *   setEnabled  clears the run's block counters and re-syncs the subscriptions. Existing pages keep
 *               the decision they loaded with, so the change shows up on the next load; the count
 *               starts from zero because "blocked in this run" is the honest reading of a reset.
 *   refreshLists passes zero age: a click on "refresh" is a request for the network, not a cache lookup.
 *
 * Why these five fields come through the door: `adblock` and `subscriptions` are created by the
 * composition root in bootstrap, while `blockedCounts` and `syncSubscriptions` belong to the network
 * services (`src/main/net.ts`); `adblockState` wraps that same store. Any copy here would be a second
 * source of truth.
 *
 * Registration: called from inside `registerIpc()` where these seven handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { AdblockReport } from '../../shared/types'
import type { AdblockStore } from '../adblock-store'
import type { AdblockSubscriptions } from '../adblock-subscriptions'

export interface AdblockIpcDeps {
  /** The rule store, read per call: null until bootstrap has created it. */
  adblock: () => AdblockStore | null
  /** The subscription lists, read per call for the same reason. */
  subscriptions: () => AdblockSubscriptions | null
  /** The sum over `blockedCounts`; the root's function, not a second loop over the map. */
  blockedTotal: () => number
  /** The run's per-tab block counts; a switch resets them. */
  blockedCounts: Map<number, number>
  /** Pushes the enabled subscription lists into the blocker; a switch re-runs it. */
  syncSubscriptions: () => void
}

export function registerAdblockIpc(deps: AdblockIpcDeps): void {
const adblockState = (): AdblockReport => {
  const state = deps.adblock()?.get() ?? { enabled: false, rules: [], allowlist: [] }
  return {
    ...state,
    blocked: deps.blockedTotal(),
    subscriptions: deps.subscriptions()?.report() ?? { lists: [], updated: null, failures: [] }
  }
}
handleIpc('aster:adblock:state', ['shell'], () => adblockState())
handleIpc('aster:adblock:setEnabled', ['shell'], (_event, enabled: boolean) => {
  const next = deps.adblock()?.setEnabled(enabled === true) ?? null
  if (next === null) return adblockState()
  // Existing pages keep the decision they loaded with, so the change shows up on the next load; the
  // count starts from zero because "blocked in this run" is the honest reading of a counter reset.
  deps.blockedCounts.clear()
  deps.syncSubscriptions()
  return adblockState()
})
handleIpc('aster:adblock:addRule', ['shell'], (_event, rule: string) => {
  deps.adblock()?.addRule(rule)
  return adblockState()
})
handleIpc('aster:adblock:removeRule', ['shell'], (_event, rule: string) => {
  deps.adblock()?.removeRule(rule)
  return adblockState()
})
handleIpc('aster:adblock:setSiteAllowed', ['shell'], (_event, site: string, allowed: boolean) => {
  deps.adblock()?.setSiteAllowed(site, allowed)
  return adblockState()
})
handleIpc('aster:adblock:setList', ['shell'], (_event, id: string, enabled: boolean) => {
  const subscriptionStore = deps.subscriptions()
  if (subscriptionStore !== null) {
    const enabledLists = subscriptionStore.enabled().filter((entry) => entry !== id)
    if (enabled === true) enabledLists.push(id)
    subscriptionStore.setEnabled(enabledLists)
  }
  return adblockState()
})
handleIpc('aster:adblock:refreshLists', ['shell'], async () => {
  // Zero age: a click on "refresh" is a request for the network, not a lookup of the cache.
  await deps.subscriptions()?.refresh(0)
  return adblockState()
})
}
