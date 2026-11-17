/**
 * The gap between Electron's network events and the rule engine.
 *
 * `adblock.ts` decides whether a request should be cancelled; it knows nothing about Electron. This file
 * is the translation, and it is separate because the translation is where the quiet bugs live:
 *
 *   The resource type has to be mapped, not passed through. Electron names fifteen kinds; the engine
 *   knows nine, and an unmapped kind must not fall back to `other` when it is really a `script` -
 *   a rule scoped to scripts would then miss it.
 *
 *   The page's host has to be remembered per request. `firstParty` needs the frame's url, which arrives
 *   only on the *first* request for a webContents; later ones carry `webContentsId` and nothing else, so
 *   a policy computed from "the current request" alone gets the first request right and every later one
 *   wrong.
 *
 *   Only http(s) is judged. `aster://`, `devtools://`, `file://` and `data:` are not the web, and
 *   cancelling one of those is not ad blocking - it is breaking the app's own pages.
 */

export type EngineResourceType = 'document' | 'subdocument' | 'script' | 'image' | 'stylesheet' | 'font' | 'media' | 'xhr' | 'other'

/**
 * Electron's `ResourceType` to the engine's.
 *
 * `mainFrame`/`subFrame` are documents; `cspReport`, `webSocket` and `ping` are `xhr`-shaped traffic, and
 * calling them `other` would exempt them from rules that target beacons. An unknown kind is `other`, which
 * is the engine's widest bucket - not a silent pass.
 */
export const toEngineType = (electronType: string): EngineResourceType => {
  switch (electronType) {
    case 'mainFrame':
      return 'document'
    case 'subFrame':
      return 'subdocument'
    case 'stylesheet':
      return 'stylesheet'
    case 'script':
      return 'script'
    case 'image':
      return 'image'
    case 'font':
      return 'font'
    case 'media':
      return 'media'
    case 'xhr':
    case 'websocket':
    case 'webSocket':
    case 'cspReport':
    case 'ping':
      return 'xhr'
    case 'other':
    case 'object':
    default:
      return 'other'
  }
}

/** Whether this url is something the blocker is allowed to judge at all. */
export const judgeable = (url: string): boolean => /^https?:\/\//i.test(url)

/** The host of a url, lowercased, or null when it has none. */
export const hostOf = (url: string): string | null => {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === '' ? null : host
  } catch {
    return null
  }
}

/**
 * Same site, counted the way people mean it: `www.example.com` and `example.com` are one site, and
 * `cdn.example.com` is a third-party host but the same site as `example.com` once the registrable part
 * matches.
 *
 * Deliberately approximate - a public-suffix list is a moving 200 KB target and the cost of being wrong
 * here is one rule that fires or does not fire - but it is written down rather than left to a guess.
 */
export const sameSite = (a: string | null, b: string | null): boolean => {
  if (a === null || b === null) return false
  const strip = (host: string): string => host.replace(/^www\./, '')
  const left = strip(a)
  const right = strip(b)
  if (left === right) return true
  return left.endsWith(`.${right}`) || right.endsWith(`.${left}`)
}

/** Whether a stored allowlist covers this host. */
export const allowlisted = (allowlist: readonly string[], host: string | null): boolean => {
  if (host === null) return false
  const lower = host.toLowerCase()
  return allowlist.some((entry) => {
    const site = entry.trim().toLowerCase().replace(/^www\./, '')
    if (site === '') return false
    return lower === site || lower.endsWith(`.${site}`)
  })
}
