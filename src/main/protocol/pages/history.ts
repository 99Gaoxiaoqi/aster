/**
 * `aster://history` - the history page (`history-page.ts` builds it).
 */

import type { AsterPageDeps } from '../types'

export function historyPageRoute(url: URL, deps: AsterPageDeps): Response | Promise<Response> {
  return new Response(deps.historyPage(url), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    }
  })
}
