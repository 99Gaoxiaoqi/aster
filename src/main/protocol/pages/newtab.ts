/**
 * `aster://newtab` - the new-tab document, filled with one JSON blob.
 *
 * It is a built React document rather than a generated string: it shares the shell's tokens and
 * components, which a page assembled in the main process cannot do. It gets its data from the element
 * filled in below, because a sandboxed tab has no preload and therefore no way to ask.
 *
 * `/assets/` under this host is served by the same route (see `built-file.ts`).
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AsterPageDeps } from '../types'

export function newtabPage(url: URL, deps: AsterPageDeps): Response | Promise<Response> {
  // The built renderer directory comes from the composition root: a relative `__dirname` would point
  // at `protocol/pages/`, one level deeper than the old inline branch did.
  const rendererRoot = deps.rendererRoot
  if (url.pathname.startsWith('/assets/')) return deps.serveBuiltFile(rendererRoot, url.pathname)
  const shell = join(rendererRoot, 'newtab.html')
  if (!existsSync(shell)) {
    // Only reachable from a build that did not include the entry. Say so; do not serve the old page and
    // let the next person believe the new one shipped.
    return new Response('new-tab page is missing from this build', { status: 500 })
  }
  const html = readFileSync(shell, 'utf8')
  // `<` escaped so a title containing `</script>` cannot end the element early.
  const data = JSON.stringify(deps.newtabBlob()).replace(/</g, '\\u003c')
  const filled = html.replace(
    /(<script id="newtab-data"[^>]*>)[\s\S]*?(<\/script>)/,
    (_match, open: string, close: string) => open + data + close
  )
  return new Response(filled, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
  })
}
