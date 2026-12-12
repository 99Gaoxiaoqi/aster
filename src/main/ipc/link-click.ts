/**
 * The quick-look link-click IPC family: a page says a link was clicked, main decides whether to open it.
 *
 * Owns: the `LINK_CLICK_CHANNEL` listener. It is an event, not a request: the page cannot ask a question
 * here and get an answer, which is why it is `ipcMain.on`. The channel name is written in
 * `shared/quick-look` and is the same one the page preload posts to.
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
