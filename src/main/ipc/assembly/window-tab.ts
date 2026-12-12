/**
 * The window, tab and page IPC families, assembled in one place.
 *
 * Why this file exists: `registerIpc()` used to wire all fifty families inline, so any two lanes that
 * added an IPC call - for different subsystems - edited the same function and conflicted. The card's
 * criterion is not "fewer lines": it is that two lanes working on different subsystems never touch the
 * same file. Window/tab is one of six such subsystems.
 *
 * "Window/tab" includes the page surface on purpose. What a tab *shows* and what that page can be
 * asked to do - find, print, preview, read its trust, be put to sleep, be sampled for CPU - is the
 * same subsystem as the tab itself; a new page command and a new tab channel are the same lane's work.
 * The four families that only move tabs around come first, the eleven that act on what is inside them
 * follow, both in the order they had inside `registerIpc()`.
 *
 * What it takes from the root: the seven shared readings these families need (`browserFor`,
 * `contextOfEvent`, `browser`, `windowFor`, `settings`, `windows`, `broadcast`) and the owners of
 * things it does not own - who opens a window, who moves a Little tab into a regular one, which spaces
 * `closeOthers` keeps pinned, whether the agent is running, which manager owns a webContents, the
 * selection bar's refusal counter and card overlay, the page language, and the per-window push.
 *
 * Registration order: these calls keep the order they had relative to each other inside
 * `registerIpc()`, and the block sits where `registerWindowIpc` sat. The one call that stays behind in
 * the root, `registerTestHooksIpc`, is still registered after them - it is guarded by
 * `ASTER_TEST_HOOKS`, and `tests/test-hooks.test.ts` locates it by counting braces from that guard in
 * `index.ts`, so moving it would mean changing a test to fit a move.
 */

import type { AgentHost } from '../../agent-host'
import type { BrowserManager } from '../../browser-manager'
import type { PageLanguage } from '../../../shared/page-copy'
import type { SelectionCards } from '../../selection-cards'
import type { SpacesStore } from '../../spaces-store'
import type { WindowContext } from '../../window/create'
import { registerCpuIpc } from '../cpu'
import { registerFindIpc } from '../find'
import { registerGroupsIpc } from '../groups'
import { registerLinkClickIpc } from '../link-click'
import { registerOrganizeIpc } from '../organize'
import { registerPageIpc } from '../page'
import { registerPermissionIpc } from '../permission'
import { registerPreviewIpc } from '../preview'
import { registerSelectionEventsIpc } from '../selection-events'
import { registerSiteIpc } from '../site'
import { registerSiteSearchIpc } from '../site-search'
import { registerSleepIpc } from '../sleep'
import { registerSuggestIpc } from '../suggest'
import { registerTabsIpc } from '../tabs'
import { registerWindowIpc } from '../window'
import type { RootServices } from '../root-services'

export interface WindowTabDeps {
  /** Opens a regular window and shows it. */
  readonly openNewRegularWindow: () => void
  /** Moves a Little window's active tab into a regular window, then closes the Little one. */
  readonly moveLittleToRegular: (context: WindowContext) => boolean
  /** Electron's `app`, narrowed to the three members these families read. */
  readonly app: Pick<Electron.App, 'quit' | 'getVersion' | 'getAppMetrics'>
  /** The space pins `aster:tabs:closeOthers` must not close. */
  readonly spaces: () => SpacesStore | null
  /** The private window `aster:tabs:newPrivate` is really about. */
  readonly openPrivateWindow: () => void
  /** The running agent, read per call: organising asks it to tidy the tabs it opened. */
  readonly agent: () => AgentHost | null
  /** The manager that owns a webContents id, or null. */
  readonly managerOfContents: (contentsId: number) => BrowserManager | null
  /** Counts selection-bar refusals so the panel can say why the bar never appeared. */
  readonly selectionRefusals: { note(reason: string): void }
  /** The card overlay, read per event: null until the first window exists. */
  readonly selectionCards: () => SelectionCards | null
  /** The language the selection bar's labels are drawn in. */
  readonly pageLanguage: () => PageLanguage
  /** Pushes an event to one window's renderer. */
  readonly sendTo: (context: WindowContext, event: unknown) => void
}

export function assembleWindowTab(root: RootServices, deps: WindowTabDeps): void {
  registerWindowIpc({
    windowFor: root.windowFor,
    contextOfEvent: root.contextOfEvent,
    openNewRegularWindow: deps.openNewRegularWindow,
    // The family is typed against the slice it reads; the value it passes is the full context that
    // `contextOfEvent` returned, so the widening back to `WindowContext` is exact.
    moveLittleToRegular: (context) => deps.moveLittleToRegular(context as WindowContext),
    app: deps.app
  })

  registerTabsIpc({ browserFor: root.browserFor, spaces: deps.spaces, openPrivateWindow: deps.openPrivateWindow })
  registerGroupsIpc({ browserFor: root.browserFor })
  registerOrganizeIpc({ browserFor: root.browserFor, agent: deps.agent })

  registerPermissionIpc({ browserFor: root.browserFor })
  registerPageIpc({ browserFor: root.browserFor, contextOfEvent: root.contextOfEvent })
  registerLinkClickIpc({ settings: () => root.settings, managerOfContents: deps.managerOfContents })
  registerSelectionEventsIpc({
    selectionRefusals: deps.selectionRefusals,
    managerOfContents: deps.managerOfContents,
    settings: () => root.settings,
    broadcast: root.broadcast,
    selectionCards: deps.selectionCards,
    pageLanguage: deps.pageLanguage
  })
  registerSleepIpc({
    contextOfEvent: root.contextOfEvent,
    browser: () => root.browser,
    sendTo: (context, event) => deps.sendTo(context as WindowContext, event)
  })
  registerSuggestIpc()
  registerSiteIpc({ managerOfTab: root.managerOfTab })
  registerPreviewIpc({ managerOfTab: root.managerOfTab })
  registerCpuIpc({ browser: () => root.browser, windows: root.windows, app: deps.app, broadcast: root.broadcast })
  registerFindIpc({ browserFor: root.browserFor, contextOfEvent: root.contextOfEvent })
  registerSiteSearchIpc({ browserFor: root.browserFor, managerOfTab: root.managerOfTab, siteSearch: () => root.siteSearch })
}
