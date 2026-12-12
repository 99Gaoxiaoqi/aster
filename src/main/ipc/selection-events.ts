/**
 * The text-selection bar's page half: a page reports a selection or an action, main places and answers it.
 *
 * Owns: the `SELECTION_EVENT_CHANNEL` listener and its `SELECTION_PLACE_CHANNEL` replies. The page end is
 * `src/preload/page-selection.ts`.
 *
 * **Registration used to be at module scope** (a top-level `ipcMain.on(...)` in `src/main/index.ts`).
 * Nothing depended on that: every field below is a getter or a module-level function read per event, so
 * nothing is captured at registration time. It is now called from inside `registerIpc()` with the other
 * families - a few hundred lines later in the same synchronous stretch of `bootstrap()`, and before any
 * renderer script can run, because a window's `loadURL` is asynchronous and `registerIpc()` returns in
 * the same task that opened it.
 *
 * Two rules are enforced here rather than in the page: the placement is computed by the shared model from
 * the viewport main knows, and the tab is found from the sender rather than from the payload. A page can
 * put any tab id it likes in a message; it cannot choose which webContents sent it.
 *
 * Why these six fields come through the door:
 *   selectionRefusals / selectionCards  module-level singletons (the overlay is built after the first window)
 *   settings                            a module-level `let`, read per event
 *   managerOfContents / broadcast       the root's own lookups
 *   pageLanguage                        reads the language setting; the bar's labels are localized
 *
 * Registration: called from inside `registerIpc()` in `src/main/index.ts`, with the other families.
 */

import { ipcMain } from 'electron'

import { placeSelectionBar, selectionBarSize } from '../../shared/selection-bar-model'
import { SELECTION_EVENT_CHANNEL, SELECTION_PLACE_CHANNEL, selectionEventOf } from '../../shared/selection-protocol'
import { selectionCopy } from '../../shared/selection-copy'
import type { PageLanguage } from '../../shared/page-copy'
import { writeRefusal } from '../../shared/selection-write'
import type { BrowserManager } from '../browser-manager'
import type { SelectionCards } from '../selection-cards'
import type { SettingsStore } from '../settings-store'

export interface SelectionEventsIpcDeps {
  /** Counts refusals so the panel can say why the bar never appeared. */
  selectionRefusals: { note(reason: string): void }
  /** The manager that owns a webContents id, or null. */
  managerOfContents: (contentsId: number) => BrowserManager | null
  /** The settings store, read per event. */
  settings: () => SettingsStore | null
  /** The shell's one broadcast channel. */
  broadcast: (event: unknown) => void
  /** The card overlay, read per event: null until the first window exists. */
  selectionCards: () => SelectionCards | null
  /** The language the bar's labels are drawn in. */
  pageLanguage: () => PageLanguage
}

export function registerSelectionEventsIpc(deps: SelectionEventsIpcDeps): void {
ipcMain.on(SELECTION_EVENT_CHANNEL, (event, payload: unknown) => {
  const refuse = (reason: string): void => {
    deps.selectionRefusals.note(reason)
    if (!event.sender.isDestroyed()) event.sender.send(SELECTION_PLACE_CHANNEL, { kind: 'ignored', reason })
  }
  const manager = deps.managerOfContents(event.sender.id)
  const tabId = manager?.tabIdOfWebContents(event.sender.id) ?? null
  if (tabId === null) return refuse(manager === null ? 'browser-not-ready' : 'tab-not-found')
  const message = selectionEventOf(payload)
  if (message === null) return refuse('payload-rejected')
  const pageHost = (() => {
    try {
      return new URL(manager?.webContentsOf(tabId)?.getURL() ?? '').hostname.replace(/^www\./, '')
    } catch {
      return ''
    }
  })()
  if (message.kind === "action") {
    if (message.action === 'hide-site') {
      if (pageHost !== '') {
        deps.settings()?.hideSelectionSite(pageHost)
        deps.broadcast({ type: 'settings', settings: deps.settings()?.publicPath() })
      }
      if (!event.sender.isDestroyed()) event.sender.send(SELECTION_PLACE_CHANNEL, { kind: "clear" })
      return
    }
    if (message.action === 'explain' || message.action === 'ask' || message.action === 'rewrite') {
      // A password field has no bar in the first place; this repeats the rule at the boundary for
      // the same reason the text rules do - a page can post an action itself.
      const target = message.target ?? null
      if (target?.password === true) return refuse('password-target')
      // One read into a local: the null check and the call must see the same overlay.
      const cards = deps.selectionCards()
      if (manager === null || manager === undefined || cards === null) return refuse('cards-not-ready')
      cards.begin({
        manager,
        tabId,
        kind: message.action,
        text: message.text,
        rect: message.rect ?? { x: 0, y: 0, width: 1, height: 1 },
        target
      })
      return
    }
    manager?.selectionAction(tabId, message.action, message.text)
    return
  }
  if (message.kind === "clear") {
    event.sender.send(SELECTION_PLACE_CHANNEL, { kind: "clear" })
    return
  }
  // A site where the eye button was used has no bar, before any geometry is computed.
  if (pageHost !== '' && deps.settings()?.getSkillsSettings().hiddenSelectionSites.includes(pageHost)) {
    event.sender.send(SELECTION_PLACE_CHANNEL, { kind: "clear" })
    return
  }
  const viewport = manager?.viewportOf(tabId) ?? null
  if (viewport === null) return refuse('tab-went-away')
  const copy = selectionCopy(deps.pageLanguage())
  const target = message.target ?? null
  const canWrite = writeRefusal(target) === null
  const actions = [
    { id: 'copy', label: copy.actions.copy, text: message.text },
    { id: 'translate', label: copy.actions.translate, title: copy.actions.translateTitle, text: message.text },
    { id: 'explain', label: copy.actions.explain, title: copy.actions.explainTitle, text: message.text },
    { id: 'ask', label: copy.actions.ask, title: copy.actions.askTitle, text: message.text },
    ...(canWrite
      ? [{ id: 'rewrite', label: copy.actions.rewrite, title: copy.actions.rewriteTitle, text: message.text }]
      : []),
    { id: 'hide-site', label: copy.actions.hideSite, title: copy.actions.hideSiteTitle }
  ]
  const placement = placeSelectionBar(
    message.rect,
    viewport,
    selectionBarSize(
      actions.map((action) => action.label),
      Math.max(1, viewport.width - 2 * 8)
    )
  )
  event.sender.send(SELECTION_PLACE_CHANNEL, {
    kind: "place",
    x: placement.left,
    y: placement.top,
    actions
  })
})
}
