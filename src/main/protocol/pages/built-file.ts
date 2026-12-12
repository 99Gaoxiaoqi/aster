/**
 * `aster://<page>/assets/...` and `aster://newtab/assets/...` - files from the built renderer.
 *
 * The guard is the whole point: the path comes from a url, and `join` would happily walk up out of the
 * directory, so `serveBuiltFile` re-checks that the resolved path is still inside it. A missing file is
 * a 404, not a fallback to the old page.
 */
import type { AsterPageDeps } from '../types'

export function builtFilePage(url: URL, deps: AsterPageDeps): Response | Promise<Response> {
  return deps.serveBuiltFile(deps.rendererRoot, url.pathname)
}
