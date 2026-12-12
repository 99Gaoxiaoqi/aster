/**
 * `aster://error` and `/error` - the page a failed address lands on.
 *
 * The failed url arrives as `?url=`, not as the address bar's own url: the page has to survive long
 * enough to show what failed, and a navigation that keeps failing cannot.
 */

import { ERROR_CSS, renderErrorPage } from '../../error-page'
import type { AsterPageDeps } from '../types'

export function errorPage(url: URL, deps: AsterPageDeps): Response | Promise<Response> {
  // The failed address arrives as a query parameter, not as the page's own url: the page has to
  // survive long enough to show the address, and a navigation that keeps failing cannot.
  const failed = url.searchParams.get('url') ?? ''
  const rawCode = Number(url.searchParams.get('code') ?? '')
  const html = renderErrorPage({
    url: failed,
    code: Number.isFinite(rawCode) ? rawCode : 0,
    description: url.searchParams.get('desc') ?? '',
    escape: deps.escapeHtml,
    lang: deps.pageLanguage(),
    style: deps.pageTokens(deps.pageFontScale()) + ERROR_CSS
  })
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    }
  })
}
