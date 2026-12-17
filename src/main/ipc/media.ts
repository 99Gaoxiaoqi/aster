/**
 * The media IPC family: what a tab has played, and the download of one item from that list.
 *
 * Owns: `aster:media:*` - list, download, tools. Three channels with three different shapes, and the
 * differences are the contract:
 *   list      which tab is asked is decided here: the caller's id, else the sending window's active
 *             tab; with neither there is no list to answer, so `[]` rather than a throw
 *   download  a failure is a value (`{ ok: false, error }`), not a rejected promise - the download can
 *             fail for a reason the person can act on (the item is gone, the tool is missing), and a
 *             rejection would lose that text in the renderer
 *   tools     the state of the download tool itself; when there is no manager yet, "not ready"
 *
 * Does not own: how a page's media is observed, which qualities exist, or what installing the tool
 * does (`media-manager.ts`, `media-tools.ts`). The empty answers here are the contract, not defaults
 * that a reader should have to guess at.
 *
 * Why these two fields come through the door:
 *   mediaManager  a module-level `let`, null until bootstrap has created it
 *   browserFor    the per-window resolver defined inside `registerIpc()`; importing it would mean
 *                 importing the composition root - a cycle the gates reject
 *
 * Registration: called from inside `registerIpc()` where these three handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { MediaQuality } from '../../shared/media'
import type { BrowserManager } from '../browser-manager'
import type { MediaManager } from '../media-manager'

export interface MediaIpcDeps {
  /** The media manager, read per call: null until bootstrap has created it. */
  mediaManager: () => MediaManager | null
  /** The sending window's manager, for `list` when the caller names no tab. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
}

export function registerMediaIpc(deps: MediaIpcDeps): void {
handleIpc('aster:media:list', ['shell'], (event, tabId?: number) => {
  const id = tabId ?? deps.browserFor(event)?.activeTab()?.id
  return id === undefined ? [] : deps.mediaManager()?.list(id) ?? []
})
handleIpc('aster:media:download', ['shell'], async (_event, tabId: number, itemId: string, quality: MediaQuality) => {
  const manager = deps.mediaManager()
  if (manager === null) return { ok: false, error: 'Media downloads are not available.' }
  try {
    const id = await manager.downloadItem(tabId, itemId, quality)
    return { ok: true, id }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
})
handleIpc('aster:media:tools', ['shell'], () => deps.mediaManager()?.toolsState() ?? { ready: false, installing: null, versions: {} })
}
