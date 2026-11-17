/**
 * Which Electron session each surface belongs to, and the invariants that must hold about it.
 *
 * Nothing here creates a session - it decides names and checks rules, so the dangerous part (moving a user's
 * logged-in pages to another partition) can be reasoned about and tested without a window.
 *
 * The invariants are the point. A wrong partition name does not throw: `persist:` dropped by accident gives an
 * in-memory partition that looks fine until the next restart, when every login is gone. And a private tab
 * that gains `persist:` stops being private while continuing to work perfectly. Neither failure says anything;
 * both are caught here instead.
 */

export type SessionLayout = 'shared' | 'split'

/** The app's own UI. Carries no website cookies. */
export const SHELL_PARTITION = 'persist:aster-shell'
/** Web content, when split. This is where the user's logins live. */
export const WEB_PARTITION = 'persist:aster-web'
/** Private tabs: deliberately **no** `persist:` prefix. That prefix is the entire mechanism. */
export const PRIVATE_PARTITION = 'aster-private'

export interface PartitionPlan {
  layout: SessionLayout
  shell: string
  web: string
  private: string
}

/**
 * The layout today, and the one proposed.
 *
 * `shared` is not a degenerate case to be tidied away: it is what every existing install runs, and the plan
 * keeps it reachable so a migration can be undone by a setting rather than by a data restore.
 */
export const planPartitions = (layout: SessionLayout): PartitionPlan => {
  if (layout === 'split') {
    return { layout, shell: SHELL_PARTITION, web: WEB_PARTITION, private: PRIVATE_PARTITION }
  }
  // shared: pages and shell are one session, exactly as `createWindow` and `new WebContentsView` do today.
  return { layout: 'shared', shell: SHELL_PARTITION, web: SHELL_PARTITION, private: PRIVATE_PARTITION }
}

/** Electron keeps a partition on disk only when its name starts with `persist:`. */
export const isPersistedPartition = (name: string): boolean => name.startsWith('persist:')

/**
 * Read a layout from a settings file that a person may have edited.
 *
 * Falls back to `shared` - today's behaviour - rather than to `split`. A typo must not be the thing that
 * silently relocates every login to a session the user has never used.
 */
export const parseLayout = (raw: unknown): SessionLayout => {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (value === 'split') return 'split'
  if (value === 'shared') return 'shared'
  return 'shared'
}

const NAME_PATTERN = /^persist:[A-Za-z0-9._-]+$|^[A-Za-z0-9._-]+$/

/**
 * Every way a plan can be wrong, in words a person can act on. Empty means valid.
 *
 * Written as a list rather than a boolean because the caller has to log what failed, and "invalid partition
 * plan" tells whoever reads the log nothing.
 */
export const partitionViolations = (plan: PartitionPlan): string[] => {
  const problems: string[] = []

  if (plan.layout !== 'shared' && plan.layout !== 'split') {
    problems.push(`unknown layout "${String(plan.layout)}": only "shared" and "split" are understood`)
  }

  for (const [role, name] of [
    ['shell', plan.shell],
    ['web', plan.web],
    ['private', plan.private]
  ] as const) {
    if (name.trim() === '') {
      problems.push(`${role} partition name is empty`)
    } else if (!NAME_PATTERN.test(name)) {
      // A name with a path separator or a space is not a partition: Electron would take it as a directory
      // under the user data folder, or reject it, and either way the error arrives much later.
      problems.push(`${role} partition name "${name}" is not a valid partition name`)
    }
  }

  if (isPersistedPartition(plan.private)) {
    // The single most damaging line in this file. A persisted private partition still works perfectly -
    // it just writes the browsing to disk, which is the opposite of what the tab was opened for.
    problems.push(`the private partition "${plan.private}" must not be persisted`)
  }

  if (plan.private === plan.shell || plan.private === plan.web) {
    problems.push('the private partition must differ from the shell and web partitions')
  }

  if (plan.layout === 'split') {
    if (!isPersistedPartition(plan.shell) || !isPersistedPartition(plan.web)) {
      problems.push('a split layout needs both shell and web partitions persisted, or every login is lost on restart')
    }
    if (plan.shell === plan.web) {
      problems.push('a split layout needs distinct shell and web partitions, or the split is a rename')
    }
  } else if (plan.web !== plan.shell) {
    problems.push('a shared layout must put pages and shell in one partition')
  }

  return problems
}

/**
 * What the user is told after cookies are copied into the new partition.
 *
 * Failure has to be visible here rather than in a log: a migration that moves 64 of 70 sites and says nothing
 * reads to the user as "this update logged me out of everything and I don't know why".
 */
export const migrationNotice = (copied: number, failed: number): string => {
  if (failed < 0 || copied < 0) return '站点登录态迁移失败，原因未知；可以重新登录，旧数据没有删除。'
  if (failed === 0) {
    return copied === 0 ? '' : `已迁移 ${copied} 个站点的登录态。`
  }
  return `有 ${failed} 个站点无法迁移登录态，需要重新登录（其余 ${copied} 个已保留）。旧数据没有删除。`
}

/**
 * Sessions that are missing a handler which must exist on all of them.
 *
 * Permission and adblock handlers are installed per session, and the comment next to them already says the
 * quiet part: a handler on one session is a handler a second partition walks around. Adding a partition
 * without its handlers does not break a feature - it silently removes a gate, which is the failure mode with
 * no symptom until a page opens the camera without asking.
 */
export const handlerGaps = (
  sessions: readonly string[],
  handlers: { permissions: readonly string[]; adblock: readonly string[] }
): string[] => {
  const gaps: string[] = []
  // Deduplicated: in the shared layout shell and web are the same name, so the natural call site - passing
  // the plan's three names - would otherwise report the same missing handler twice and read as two problems.
  for (const session of [...new Set(sessions)]) {
    if (!handlers.permissions.includes(session)) {
      gaps.push(`${session} has no permission handler, so a page there can open the camera without asking`)
    }
    if (!handlers.adblock.includes(session)) {
      gaps.push(`${session} has no adblock handler, so requests there are never inspected`)
    }
  }
  return gaps
}

/**
 * Whether an IPC message came from the app's own window.
 *
 * By identity, not by URL: `senderFrame.url` is a string the page has a hand in, while the webContents id is
 * an object identity a page cannot reach. A null shell id (window closed) refuses everything.
 */
export const isShellSender = (senderId: number, shellContentsId: number | null): boolean =>
  shellContentsId !== null && senderId === shellContentsId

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
 * Electron reports seconds; `Date.now()` reports milliseconds. Comparing one against the other marks every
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
    // Spread only what exists: this project compiles with `exactOptionalPropertyTypes`, where an explicit
    // `undefined` is not the same as an absent key - and for a cookie, "no Path attribute" and "Path:
    // undefined" are not the same thing either. (Type-only change; behaviour identical. Cindy, while
    // wiring - reported to its author.)
    copy.push({
      name,
      ...(domain === undefined ? {} : { domain }),
      ...(typeof cookie.path === 'string' ? { path: cookie.path } : {}),
      secure: cookie.secure === true,
      httpOnly: cookie.httpOnly === true,
      ...(expiry === null ? {} : { expirationDate: expiry }),
      hostOnly
    })
  }
  return { copy, skipped }
}
