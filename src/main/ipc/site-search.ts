/**
 * The site-search IPC family: three channels for the learned search templates.
 *
 * Owns: `aster:site-search:*` - probe (watch a page do its own search and remember the template),
 * list, forget. `probe` is the only one with a body, and its body is the point of the family: the
 * page-side reading belongs to the manager that owns the `webContents`, the deciding belongs to
 * `learnSearchTemplate` (tested without a browser), and nothing is stored unless a template comes
 * back. An empty answer means "this page has no discoverable search", and writing that down would
 * put rows in the settings page that cannot search.
 *
 * Does not own: how a page is read (`browser-manager.ts`, via `probeSearch`), what counts as a search
 * box (`site-search.ts`), or where the rows live (`site-search-store.ts`). Imported directly rather
 * than passed through the door: `learnSearchTemplate` and `sanitizeProbe` are leaf functions with no
 * route back to the composition root, so a door field for them would only be forwarding.
 *
 * Why these three fields come through the door:
 *   browserFor    the per-window resolver defined inside `registerIpc()`; importing it would mean
 *                 importing the composition root - a cycle the gates reject
 *   managerOfTab  the root's own "which manager owns this tab id" lookup, shared rather than copied
 *   siteSearch    a module-level `let`, null until bootstrap has opened the file
 *
 * Registration: called from inside `registerIpc()` where these handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { BrowserManager } from '../browser-manager'
import { learnSearchTemplate, sanitizeProbe } from '../site-search'
import type { SiteSearchStore } from '../site-search-store'

export interface SiteSearchIpcDeps {
  /** The sending window's manager, or null when the event has no window. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
  /** The manager that owns a tab id, for a probe that names a tab outside the sending window. */
  managerOfTab: (tabId: number) => BrowserManager | null
  /** The learned templates, read per call: null until bootstrap has opened the file. */
  siteSearch: () => SiteSearchStore | null
}

export function registerSiteSearchIpc(deps: SiteSearchIpcDeps): void {
/**
 * Watch the current page do its own search and remember what it saw.
 *
 * The page-side reading is `SEARCH_PROBE_SCRIPT` (browser-manager owns the webContents); the deciding is
 * `learnSearchTemplate`, which is tested without a browser. Nothing is stored unless a template comes
 * back: an empty answer means "this page has no discoverable search", and writing that down would make
 * the settings page show rows that cannot search.
 */
handleIpc('aster:site-search:probe', ['shell'], async (event, tabId?: number) => {
  const manager = tabId === undefined ? deps.browserFor(event) : deps.managerOfTab(tabId)
  const read = await manager?.probeSearch(tabId)
  if (!read) return { ok: false as const, reason: '这个页面读不到（可能已经关闭，或不是 http 页面）' }
  const template = learnSearchTemplate(sanitizeProbe(read.probe), read.url)
  if (template === null) return { ok: false as const, reason: '这个页面没有可学的搜索框' }
  const stored = deps.siteSearch()?.remember(read.url, { ...template, learnedAt: new Date().toISOString() })
  if (stored === undefined) return { ok: false as const, reason: '搜索模板没能存下来' }
  if (!stored.ok) return { ok: false as const, reason: stored.invalid }
  return { ok: true as const, host: stored.host, template }
})
handleIpc('aster:site-search:list', ['shell'], () => deps.siteSearch()?.all() ?? [])
handleIpc('aster:site-search:forget', ['shell'], (_event, host: string) => deps.siteSearch()?.forget(host) ?? false)
}
