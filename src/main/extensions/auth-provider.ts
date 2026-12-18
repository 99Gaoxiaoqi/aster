/**
 * The extension side of proxy authentication, as pure Chrome-shaped data.
 *
 * An extension may answer a 407/401 only when its manifest declares webRequest with an auth
 * permission and its host patterns cover the URL. These helpers keep that rule testable without a
 * browser process; the shim in `shims.ts` delivers the event and waits for the first answer.
 */
import type { AuthChallenge } from '../auth-broker'

export interface AuthResponse {
  cancel?: boolean
  authCredentials?: { username: string; password: string }
}

export function mayProvideAuth(manifest: { manifest_version?: number | undefined; permissions?: unknown[] | undefined }): boolean {
  const permissions = (manifest.permissions ?? []).filter((entry): entry is string => typeof entry === 'string')
  return (
    permissions.includes('webRequest') &&
    (permissions.includes('webRequestAuthProvider') || permissions.includes('webRequestBlocking'))
  )
}

export function hostPatterns(manifest: { permissions?: unknown[] | undefined; host_permissions?: unknown[] | undefined }): string[] {
  return [...(manifest.host_permissions ?? []), ...(manifest.permissions ?? [])].filter(
    (entry): entry is string => typeof entry === 'string' && (entry === '<all_urls>' || entry.includes('://'))
  )
}

export function matchesPattern(url: string, pattern: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  const scheme = parsed.protocol.slice(0, -1)
  if (pattern === '<all_urls>') return ['http', 'https', 'ws', 'wss', 'ftp', 'file'].includes(scheme)
  const match = /^(\*|[a-z][a-z0-9+.-]*):\/\/([^/]*)(\/.*)?$/i.exec(pattern)
  if (match === null) return false
  const [, patternScheme = '', rawHost = '', path = '/*'] = match
  if (patternScheme === '*' ? !['http', 'https', 'ws', 'wss'].includes(scheme) : patternScheme!.toLowerCase() !== scheme) {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  const want = rawHost.toLowerCase().replace(/:\d+$|:\*$/, '')
  if (want !== '*') {
    if (want.startsWith('*.')) {
      const base = want.slice(2)
      if (host !== base && !host.endsWith(`.${base}`)) return false
    } else if (host !== want) return false
  }
  const pathAndQuery = `${parsed.pathname}${parsed.search}`
  const re = new RegExp(`^${path.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
  return re.test(pathAndQuery)
}

export const matchesAny = (url: string, patterns: readonly string[]): boolean =>
  patterns.some((pattern) => matchesPattern(url, pattern))

export const canAnswerAuth = (manifest: { manifest_version?: number | undefined; permissions?: unknown[] | undefined; host_permissions?: unknown[] | undefined }, url: string): boolean =>
  mayProvideAuth(manifest) && matchesAny(url, hostPatterns(manifest))

export const chromeAuthDetails = (
  requestId: string,
  challenge: AuthChallenge,
  tabId: number,
  now = Date.now()
): Record<string, unknown> => ({
  requestId,
  url: challenge.url,
  method: 'GET',
  frameId: challenge.firstAuthAttempt ? 0 : -1,
  parentFrameId: -1,
  tabId,
  type: challenge.firstAuthAttempt ? 'main_frame' : 'other',
  timeStamp: now,
  scheme: challenge.scheme.toLowerCase(),
  realm: challenge.realm,
  challenger: { host: challenge.host, port: challenge.port },
  isProxy: challenge.isProxy,
  statusLine: challenge.isProxy ? 'HTTP/1.1 407 Proxy Authentication Required' : 'HTTP/1.1 401 Unauthorized',
  statusCode: challenge.status
})

export const combineAuthResponses = (responses: readonly (AuthResponse | undefined | null)[]): AuthResponse | undefined => {
  for (const response of responses) {
    const credentials = response?.authCredentials
    if (credentials !== undefined && typeof credentials.username === 'string' && typeof credentials.password === 'string') {
      return { authCredentials: credentials }
    }
  }
  return responses.some((response) => response?.cancel === true) ? { cancel: true } : undefined
}

