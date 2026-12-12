/**
 * The `aster://` route table, and the one handler that `protocol.handle('aster', …)` binds to.
 *
 * Why a table: this used to be one `if` chain inside the composition root, so adding a page meant
 * inserting a branch into a 300-line function and two people adding two pages collided by
 * construction. A row here is a path and a page function - nothing else - and the order only matters
 * for the one prefix row (`/assets/`), which is last on purpose.
 *
 * The pages themselves live in `./pages/*.ts`, one file each, and take `AsterPageDeps` (see
 * `./types.ts`) instead of reaching for the composition root. `index.ts` keeps exactly one thing:
 * the `protocol.handle` binding and the object that satisfies these deps.
 *
 * Two rows are not page files yet: `/activity` and `/downloads` still carry their write paths
 * (`activityRuntime`, the media download starter, the undo snapshots) and the stores behind them are
 * filled in by bootstrap, so they come in through the deps object as functions. They are the next two
 * to get their own files - the row shape does not change when they do.
 */
import type { AsterPageDeps, AsterRoute } from './types'

import { activityPageRoute } from './pages/activity'
import { builtFilePage } from './pages/built-file'
import { downloadsPageRoute } from './pages/downloads'
import { bookmarksPage } from './pages/bookmarks'
import { errorPage } from './pages/error'
import { historyPageRoute } from './pages/history'
import { newtabPage } from './pages/newtab'
import { quickLookPage } from './pages/quick-look'
import { readerPage } from './pages/reader'
import { recallPageRoute } from './pages/recall'
import { selectionCardPage } from './pages/selection-card'
import { translatePageRoute } from './pages/translate'
import { unknownPage } from './pages/unknown'

/**
 * The table.
 *
 * `path` is matched two ways, because both spellings exist in the app: `aster://error` (a host) and
 * `/error` (a path under an aster page). The matcher below tries the host first and then the path,
 * which is the same precedence the old `if` chain had.
 *
 * `/assets/` is the only prefix row. It is host-scoped (`aster://newtab/assets/x.js`) and sits just
 * before `/newtab`, because the old code checked the prefix inside the new-tab branch - keeping that
 * order means the same urls reach the same pages.
 */
export const ASTER_ROUTES: readonly AsterRoute[] = [
  { path: '/selection-card', handle: selectionCardPage },
  { path: '/quick-look', handle: quickLookPage },
  { path: '/error', handle: errorPage },
  { path: '/history', handle: historyPageRoute },
  { path: '/bookmarks', handle: bookmarksPage },
  { path: '/reader', handle: readerPage },
  { path: '/translate', handle: translatePageRoute },
  { path: '/recall', handle: recallPageRoute },
  { path: '/activity', handle: activityPageRoute },
  { path: '/downloads', handle: downloadsPageRoute },
  // `aster://newtab/assets/...` is the built renderer under the new-tab host. It sits before the
  // `/newtab` row because the old code checked the prefix inside the new-tab branch, before rendering.
  { path: '/assets', handle: builtFilePage, prefix: true, host: 'newtab' },
  { path: '/newtab', handle: newtabPage }
]

/**
 * The page a route answers with, or the catch-all.
 *
 * Kept here rather than inside each page so a new row cannot accidentally widen the match: a route
 * says which path it owns, and this loop is the only thing that decides.
 */
export function routeFor(url: URL): AsterRoute | null {
  const name = url.hostname === '' ? '' : '/' + url.hostname
  for (const route of ASTER_ROUTES) {
    if (route.prefix === true) {
      if (route.host !== undefined && url.hostname !== route.host) continue
      if (url.pathname.startsWith(route.path + '/')) return route
      continue
    }
    if (name === route.path || url.pathname === route.path) return route
  }
  return null
}

/**
 * The handler `protocol.handle('aster', …)` gets.
 *
 * It is async because two pages await work (translate, recall) and because `Response` bodies are
 * allowed to be promises; a sync page's value is returned as-is.
 */
export function createAsterHandler(deps: AsterPageDeps): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const route = routeFor(url)
    if (route === null) return unknownPage(url, deps)
    return route.handle(url, deps)
  }
}
