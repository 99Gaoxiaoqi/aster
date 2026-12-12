/**
 * `aster://recall?q=...` - the "where was I" page: history matches, widened by the agent when a
 * provider is configured.
 */

import type { AsterPageDeps } from '../types'

export async function recallPageRoute(url: URL, deps: AsterPageDeps): Promise<Response> {
  const html = await deps.recallPage(url)
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}
