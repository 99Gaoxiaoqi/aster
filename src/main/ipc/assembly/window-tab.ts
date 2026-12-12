/**
 * The window and tab IPC families, assembled in one place.
 *
 * Why this file exists: `registerIpc()` used to wire all fifty families inline, so any two lanes that
 * added an IPC call - for different subsystems - edited the same function and conflicted. The card's
 * criterion is not "fewer lines": it is that two lanes working on different subsystems never touch the
 * same file. Window/tab is one of six such subsystems.
 *
 * What it takes from the root: only what these four families actually read. `browserFor`/`windowFor`
 * come from the shared face (`RootServices`) because six assemblies need the same two fallbacks; the
 * rest is this subsystem's own business - who opens a window, who moves a Little tab into a regular
 * one, which spaces a `closeOthers` keeps pinned, and whether the agent is running (organise asks it to
 * tidy up after the fact).
 *
 * Registration order: these four calls keep the order they had inside `registerIpc()`, and they sit
 * where `registerWindowIpc` sat. The one call that stays behind in the root, `registerTestHooksIpc`, is
 * still registered after them - it is guarded by `ASTER_TEST_HOOKS`, and `tests/test-hooks.test.ts`
 * locates it by counting braces from that guard in `index.ts`, so moving it would mean changing a test
 * to fit a move.
 */

import type { AgentHost } from '../../agent-host'
import type { SpacesStore } from '../../spaces-store'
import type { WindowContext } from '../../window/create'
import { registerGroupsIpc } from '../groups'
import { registerOrganizeIpc } from '../organize'
import { registerTabsIpc } from '../tabs'
import { registerWindowIpc } from '../window'
import type { RootServices } from '../root-services'

export interface WindowTabDeps {
  /** Opens a regular window and shows it. */
  readonly openNewRegularWindow: () => void
  /** Moves a Little window's active tab into a regular window, then closes the Little one. */
  readonly moveLittleToRegular: (context: WindowContext) => boolean
  /** Electron's `app`, narrowed to the two members the window family reads. */
  readonly app: Pick<Electron.App, 'quit' | 'getVersion'>
  /** The space pins `aster:tabs:closeOthers` must not close. */
  readonly spaces: () => SpacesStore | null
  /** The private window `aster:tabs:newPrivate` is really about. */
  readonly openPrivateWindow: () => void
  /** The running agent, read per call: organising asks it to tidy the tabs it opened. */
  readonly agent: () => AgentHost | null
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
}
