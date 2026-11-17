// Appends the cookie-copy planner to session-partition.ts, then verifies the append landed.
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'src/main/session-partition.ts'
const marker = 'export const planCookieCopy'

const addition = `
/**
 * A cookie as Electron hands it back, reduced to what a copy has to decide about.
 *
 * Fields are optional because the value crosses from Chromium and this file should not assume otherwise.
 */
export interface CookieLike {
  name: string
  domain?: string
  path?: string
  secure?: boolean
  httpOnly?: boolean
  /** Seconds since the epoch, per Electron. Absent for session cookies. */
  expirationDate?: number
  /** True only when the cookie was set without a Domain attribute. */
  hostOnly?: boolean
}

export interface CopyPlan {
  copy: CookieLike[]
  skipped: Array<{ name: string; reason: string }>
}

/** Epoch seconds above this are almost certainly milliseconds: 1e11 seconds is the year 5138. */
const MILLISECOND_FLOOR = 1e11

/**
 * Expiry in seconds, or null for a session cookie.
 *
 * Electron reports seconds; \`Date.now()\` reports milliseconds. Comparing one against the other marks every
 * live cookie expired, or every expired one live, and says nothing either way - which is exactly the kind of
 * mistake a migration cannot afford to make silently.
 */
export const expiryInSeconds = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return value > MILLISECOND_FLOOR ? Math.floor(value / 1000) : value
}

/**
 * Which cookies are worth copying, and why the rest are not.
 *
 * An expired cookie costs a wasted call, and worse, counts as a migration failure the user is then told
 * about. Deciding here means the notice reports real losses rather than noise.
 */
export const planCookieCopy = (cookies: readonly unknown[], nowSeconds: number): CopyPlan => {
  const copy: CookieLike[] = []
  const skipped: Array<{ name: string; reason: string }> = []
  for (const entry of cookies) {
    if (typeof entry !== 'object' || entry === null) continue
    const cookie = entry as Record<string, unknown>
    const name = typeof cookie.name === 'string' ? cookie.name.trim() : ''
    if (name === '') {
      skipped.push({ name: '(unnamed)', reason: 'no name, so it cannot be set in the new session' })
      continue
    }
    const expiry = expiryInSeconds(cookie.expirationDate)
    if (expiry !== null && expiry <= nowSeconds) {
      skipped.push({ name, reason: 'already expired' })
      continue
    }
    const domain = typeof cookie.domain === 'string' ? cookie.domain : undefined
    // A missing leading dot means host-only. Widening that to a domain cookie during a copy would let the
    // value be sent to subdomains it was never scoped to - a quieter cookie than the user ever granted.
    const hostOnly = cookie.hostOnly === true || (domain !== undefined && !domain.startsWith('.'))
    copy.push({
      name,
      domain,
      path: typeof cookie.path === 'string' ? cookie.path : undefined,
      secure: cookie.secure === true,
      httpOnly: cookie.httpOnly === true,
      expirationDate: expiry === null ? undefined : expiry,
      hostOnly
    })
  }
  return { copy, skipped }
}
`

const source = readFileSync(file, 'utf8')
if (source.includes(marker)) {
  console.error('already present, nothing appended')
  process.exit(1)
}
const next = source + addition
if (next === source) {
  console.error('append changed nothing')
  process.exit(1)
}
writeFileSync(file, next)
console.log('appended ' + (next.length - source.length) + ' characters')
