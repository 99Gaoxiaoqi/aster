/**
 * `aster://translate` - the selection-translation result page.
 *
 * Only a selection lands here now: whole-page translation rewrites the page in place, so there is no
 * extracted article to render and no `?page=` key to look up.
 */

import type { AsterPageDeps } from '../types'

export async function translatePageRoute(url: URL, deps: AsterPageDeps): Promise<Response> {
  // Only a selection lands on this page now. Whole-page translation rewrites the page in place,
  // so there is no extracted article to render here and no `?page=` key to look up.
  const html = await deps.translatePage(url)
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}
