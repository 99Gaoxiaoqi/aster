/**
 * Certificate failures: stop by default, and remember a user's explicit "continue anyway" only for the
 * current process and only the host they chose.
 *
 * `site-trust.ts` remains the authority for the address-bar verdict. A bypass here never turns a failed
 * verification into `secure: true`; it only tells Chromium that this session may load the page after
 * the user clicked the one-time continuation link on the error page.
 */
import { randomUUID } from 'node:crypto'
import { app, type Session } from 'electron'

interface Failure {
  readonly session: Session
  readonly url: string
  readonly error: string
  readonly at: number
}

interface ContinueToken {
  readonly session: Session
  readonly url: string
  readonly expiresAt: number
}

const FAILURE_TTL_MS = 10 * 60_000
const TOKEN_TTL_MS = 5 * 60_000
const failures = new Map<string, Failure>()
const tokens = new Map<string, ContinueToken>()
const bypassed = new WeakMap<Session, Set<string>>()
const verified = new WeakSet<Session>()
let installed = false

const normalized = (raw: string): string | null => {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.href
  } catch {
    return null
  }
}

const originOf = (raw: string): string | null => {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

export function isCertificateBypassed(session: Session, rawUrl: string): boolean {
  const origin = originOf(rawUrl)
  return origin !== null && (bypassed.get(session)?.has(origin) ?? false)
}

export function bypassCertificateForSession(session: Session, rawUrl: string): boolean {
  const origin = originOf(rawUrl)
  if (origin === null) return false
  const set = bypassed.get(session) ?? new Set<string>()
  set.add(origin)
  bypassed.set(session, set)
  return true
}

/** Keep the normal Chromium verdict and expose verification facts where the fork supports them. */
export function ensureCertificateVerifier(session: Session): void {
  if (verified.has(session)) return
  verified.add(session)
  const target = session as unknown as {
    setCertificateVerifyProc?: (proc: (request: unknown, callback: (result: number) => void) => void) => void
  }
  if (typeof target.setCertificateVerifyProc !== 'function') return
  target.setCertificateVerifyProc((_request, callback) => callback(-3))
}

export function recordCertificateFailure(session: Session, url: string, error = 'net::ERR_CERT_AUTHORITY_INVALID'): void {
  const now = Date.now()
  const normalizedUrl = normalized(url)
  if (normalizedUrl === null) return
  for (const [key, failure] of failures) {
    if (now - failure.at > FAILURE_TTL_MS) failures.delete(key)
  }
  failures.set(normalizedUrl, { session, url: normalizedUrl, error, at: now })
  if (failures.size > 100) {
    const oldest = [...failures.entries()].sort((a, b) => a[1].at - b[1].at)[0]
    if (oldest !== undefined) failures.delete(oldest[0])
  }
}

/** The error page asks for a token only for a URL that actually failed certificate verification. */
export function certificateContinueToken(failedUrl: string): string | null {
  const normalizedUrl = normalized(failedUrl)
  if (normalizedUrl === null) return null
  const failure = failures.get(normalizedUrl)
  if (failure === undefined || Date.now() - failure.at > FAILURE_TTL_MS) return null
  const now = Date.now()
  for (const [key, token] of tokens) {
    if (now > token.expiresAt) tokens.delete(key)
  }
  const token = randomUUID()
  tokens.set(token, { session: failure.session, url: failure.url, expiresAt: now + TOKEN_TTL_MS })
  return token
}

/** Consume a one-time continuation token and return the URL to navigate to. */
export function consumeCertificateContinue(token: string): string | null {
  const entry = tokens.get(token)
  if (entry === undefined) return null
  tokens.delete(token)
  if (Date.now() > entry.expiresAt) return null
  if (!bypassCertificateForSession(entry.session, entry.url)) return null
  return entry.url
}

/**
 * A failed certificate must stay a non-OK verification fact for site-trust, even after the user
 * explicitly continued this origin for the current run.
 */
export function certificateTrustFailure(session: Session | null | undefined, rawUrl: string): string | null {
  if (session === null || session === undefined) return null
  const origin = originOf(rawUrl)
  if (origin === null) return null
  const now = Date.now()
  for (const failure of failures.values()) {
    if (now - failure.at > FAILURE_TTL_MS) continue
    if (failure.session !== session) continue
    if (originOf(failure.url) === origin) return failure.error
  }
  return isCertificateBypassed(session, rawUrl) ? 'net::ERR_CERT_AUTHORITY_INVALID' : null
}

export function installCertificateRuntime(): void {
  if (installed) return
  installed = true
  app.on('certificate-error', (event, webContents, url, error, _certificate, callback) => {
    event.preventDefault()
    const session = webContents?.session
    if (session === undefined) {
      callback(false)
      return
    }
    ensureCertificateVerifier(session)
    if (isCertificateBypassed(session, url)) {
      callback(true)
      return
    }
    recordCertificateFailure(session, url, error)
    callback(false)
  })
}
