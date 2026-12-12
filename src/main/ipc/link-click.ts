/**
 * The quick-look link-click IPC family: a page says a link was clicked, main decides whether to open it.
 *
 * Owns: the `LINK_CLICK_CHANNEL` listener.
 *
 * **Why `on` and not `handle`:** the page posts and walks away - there is nothing to answer, and a
 * channel with no reply cannot be mistaken for a permission check. A `handle` here would mean the page
 * waits for a decision it is not asking for.
 *
 * **Who sends it:** `src/preload/page.ts`, and only when the quick-look setting is on. Main reads the
 * setting again rather than trusting that, because a page can post to the channel without going
 * through its own preload.
 *
 * **What breaks if this listener is removed:** quick-look link clicks stop opening the floating card.
 * Nothing throws - the page keeps posting into a channel nobody listens on - so the failure is silent.
 * That silence is why the reason lives here and not in a test: the suite's only red would come from the
 * dead-code gates, which say nothing about whether the feature works.
 *
 * The tab is resolved from the sender, never from the payload: a page may put anything in a payload, and
 * "which tab is this" is a fact only the process that owns the view can answer.
 *
 * Why these two fields come through the door:
 *   settings           a module-level `let`; the setting itself decides whether the click is looked at
 *   managerOfContents  the root's lookup by webContents id
 *
 * Registration: called from inside `registerIpc()` where this listener used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { ipcMain } from 'electron'

import { LINK_CLICK_CHANNEL, linkClickReportOf } from '../../shared/quick-look'
import type { BrowserManager } from '../browser-manager'
import type { SettingsStore } from '../settings-store'

export interface LinkClickIpcDeps {
  /** The settings store, read per click. */
  settings: () => SettingsStore | null
  /** The manager that owns a webContents id, or null. */
  managerOfContents: (contentsId: number) => BrowserManager | null
}

export function registerLinkClickIpc(deps: LinkClickIpcDeps): void {
ipcMain.on(LINK_CLICK_CHANNEL, (event, payload: unknown) => {
  if (deps.settings()?.getBehaviour().openLinksInQuickLook !== true) return
  const report = linkClickReportOf(payload)
  if (report === null) return
  const manager = deps.managerOfContents(event.sender.id)
  const tabId = manager?.tabIdOfWebContents(event.sender.id) ?? null
  if (tabId === null) return
  manager?.openQuickLookFromClick(tabId, report.url, report.rect)
})
}
