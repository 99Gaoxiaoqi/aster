/**
 * The catch-all for an `aster://` address nothing recognised.
 *
 * It used to draw the new-tab marketing page, which made a typo look like a working address: the page
 * said "Ask, browse, act" and offered a search box while the address bar showed `aster://typo`. An
 * unknown internal address says so, and offers the two places a person is likely to have meant.
 *
 * The body is `unknownInternalPage` in the composition root for now: it is the last page still built
 * from that file's copy helpers, and moving it would drag `pageCopy`/`fill` out with it for one 404
 * page. When it moves, it moves here.
 */
import type { AsterPageDeps } from '../types'

export function unknownPage(url: URL, deps: AsterPageDeps): Response | Promise<Response> {
  return new Response(deps.unknownInternalPage(url), {
    headers: { 'content-type': 'text/html; charset=utf-8' }
  })
}
