/**
 * The web-search IPC family: which service is chosen, and whether a key is stored for it.
 *
 * The key lives in main and never crosses IPC back to the renderer: the surface only learns whether one
 * is stored. Every change reconfigures the agent, because the tool's presence in the function table is
 * exactly whether the chosen service has a key.
 *
 * Does not own: what a provider is or where the key is kept (`search-store.ts`), the agent's
 * reconfiguration (`searchChanged`, which closes over the root's settings and agent), or which
 * providers exist (`isSearchProvider`, imported directly - a leaf module).
 *
 * `asProvider` moved here with the handlers. It is three lines and closes over nothing but the leaf
 * import, so a door field for it would only be forwarding; the throw is unchanged - an unknown provider
 * is a caller bug, and saying so beats silently choosing one.
 *
 * Why these two fields come through the door: `search` is a module-level `let` (null until bootstrap),
 * and `searchChanged` is the root's closure over `settings` + `agent`.
 *
 * Registration: called from inside `registerIpc()` where these four handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { isSearchProvider, type SearchProviderId } from '../../shared/search'
import type { AgentHost } from '../agent-host'
import type { SearchStore } from '../search-store'
import type { SettingsStore } from '../settings-store'

export interface SearchIpcDeps {
  /** The search store, read per call: null until bootstrap has created it. */
  search: () => SearchStore | null
  /** Settings and the agent are what `searchChanged` reads; both are module-level `let`s. */
  settings: () => SettingsStore | null
  agent: () => AgentHost | null
}

/**
 * Reconfigure the agent after any change here: the tool's presence in its function table is exactly
 * whether the chosen service has a key. The settings write is what the agent re-reads, so this is the
 * same call the provider channels make - and it was a local closure in `registerIpc()` until now.
 */
const searchChanged = async (deps: SearchIpcDeps): Promise<void> => {
  const store = deps.settings()
  if (store !== null) await deps.agent()?.configure(store.get().provider).catch(() => undefined)
}

const asProvider = (value: unknown): SearchProviderId => {
  if (!isSearchProvider(value)) throw new Error(`No search provider ${String(value)}.`)
  return value
}

export function registerSearchIpc(deps: SearchIpcDeps): void {
handleIpc('aster:search:state', ['shell'], () => deps.search()?.state() ?? null)
handleIpc('aster:search:setProvider', ['shell'], async (_event, provider: unknown) => {
  const store = deps.search()
  if (store === null) return null
  const state = store.setProvider(asProvider(provider))
  await searchChanged(deps)
  return state
})
handleIpc('aster:search:connect', ['shell'], async (_event, input: { provider?: unknown; key?: unknown }) => {
  const store = deps.search()
  if (store === null) return null
  const state = store.connect(asProvider(input?.provider), typeof input?.key === 'string' ? input.key : '')
  await searchChanged(deps)
  return state
})
handleIpc('aster:search:disconnect', ['shell'], async (_event, provider: unknown) => {
  const store = deps.search()
  if (store === null) return null
  const state = store.disconnect(asProvider(provider))
  await searchChanged(deps)
  return state
})
}
