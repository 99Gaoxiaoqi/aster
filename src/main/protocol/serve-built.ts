/**
 * One file out of the built renderer, for a document the aster:// handler serves.
 *
 * The guard is the whole point: the path comes from a url, and `join` would happily walk up out of the
 * directory, so the resolved path has to still be inside it. A missing file is a 404 and not a fallback -
 * a page that quietly gets the wrong script looks like a rendering bug for an hour.
 *
 * It was a nested function of `bootstrap` until #110; nothing about it needs the composition root.
 */
import { existsSync, readFileSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'

export function serveBuiltFile(root: string, pathname: string): Response {
  const resolvedRoot = resolve(root)
  const resolved = resolve(resolvedRoot, `.${pathname}`)
  if (!resolved.startsWith(resolvedRoot + sep) || !existsSync(resolved)) {
    return new Response('not found', { status: 404 })
  }
  const types: Record<string, string> = {
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.png': 'image/png'
  }
  const ext = extname(resolved).toLowerCase()
  return new Response(readFileSync(resolved), {
    headers: {
      'content-type': types[ext] ?? 'application/octet-stream',
      // Hashed filenames: safe to cache, and caching is what keeps a new tab from re-downloading the bundle.
      'cache-control': 'public, max-age=31536000, immutable'
    }
  })
}
