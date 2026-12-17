/**
 * The route-rule IPC family: list the rules, add one, remove one, and resolve a URL against them.
 *
 * Owns: `aster:routes:*` - four channels. Three of them read and write the routes held by the settings
 * store; `resolve` asks the browser manager, because only it knows which tab is navigating.
 *
 * Why these two fields come through the door:
 *   settings  a module-level `let` holding the store that owns the rules
 *   browser   a module-level `let`, read per call: null until bootstrap has created it
 *
 * Why `addRoute` is imported rather than passed: it is a leaf in `route-rules.ts` (a pure validator that
 * returns the next list or a refusal), the same shape as `megabytes` in `data-counts.ts`.
 *
 * Registration: called from inside `registerIpc()` where these four handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { addRoute, type RouteRuleInput } from '../route-rules'
import type { BrowserManager } from '../browser-manager'
import type { SettingsStore } from '../settings-store'

export interface RoutesIpcDeps {
  /** The settings store that owns the rules, read per call. */
  settings: () => SettingsStore | null
  /** The browser manager, for `routeFor`. */
  browser: () => BrowserManager | null
}

export function registerRoutesIpc(deps: RoutesIpcDeps): void {
handleIpc('aster:routes:list', ['shell'], () => deps.settings()?.getBehaviour().routes ?? [])

handleIpc('aster:routes:add', ['shell'], (_event, input: RouteRuleInput) => {
  const current = deps.settings()?.getBehaviour().routes ?? []
  // Refused before it is stored, and the refusal says which part is wrong: a rule written into the file
  // but unable to match anything looks exactly like a rule that never matched, and by then the person
  // who typed it has no way to tell the two apart.
  const verdict = addRoute(current, input)
  if (!verdict.ok) return verdict
  return { ok: true as const, routes: deps.settings()?.setBehaviour({ routes: [...verdict.routes] }).routes ?? [] }
})
handleIpc('aster:routes:remove', ['shell'], (_event, pattern: string) => {
  const current = deps.settings()?.getBehaviour().routes ?? []
  return deps.settings()?.setBehaviour({ routes: current.filter((rule) => rule.pattern !== pattern) }).routes ?? []
})
handleIpc('aster:routes:resolve', ['shell'], (_event, url: string) => deps.browser()?.routeFor(url) ?? { action: 'leave', url })
}
