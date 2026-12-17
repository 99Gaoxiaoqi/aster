/**
 * The hover-preview IPC family: one page's first screen, captured on demand and cached in main.
 *
 * Owns: `aster:preview:get`, and the small cache behind it. The cache is a `let` that used to live in
 * `registerIpc()`; nothing outside this file ever read it, so it moves here rather than becoming a
 * dependency.
 *
 * Why this field comes through the door: `managerOfTab` is the root's lookup by tab id, because a
 * hovered tab can belong to any window.
 *
 * Registration: called from inside `registerIpc()` where this handler used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { PREVIEW_WIDTH, canPreview, previewFor, toPreviewEntry, upsertPreview, type PreviewEntry } from '../page-previews'
import type { BrowserManager } from '../browser-manager'

export interface PreviewIpcDeps {
  /** The manager that owns a tab id, or null. */
  managerOfTab: (tabId: number) => BrowserManager | null
}

export function registerPreviewIpc(deps: PreviewIpcDeps): void {
let previewCache: PreviewEntry[] = []

handleIpc('aster:preview:get', ['shell'], async (_event, tabId: number) => {
  const manager = deps.managerOfTab(tabId)
  if (!manager) return null
  const info = manager.getTab(tabId)
  if (!info || !canPreview(info.url)) return null
  const cached = previewFor(previewCache, info.url)
  if (cached) return cached
  const dataUrl = await manager.capturePage(tabId, PREVIEW_WIDTH)
  if (dataUrl === null) return null
  const entry = toPreviewEntry(info.url, dataUrl, Date.now(), PREVIEW_WIDTH)
  if (entry !== undefined) previewCache = upsertPreview(previewCache, entry)
  return previewFor(previewCache, info.url)
})
}
