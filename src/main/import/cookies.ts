/**
 * Chromium's cookie table, turned into the parameters DevTools' `Network.setCookie` takes.
 *
 * Why the protocol rather than Electron's `session.cookies.set`: only the protocol carries a cookie's
 * partition (CHIPS), its priority, and the scheme and port it was set from. A partitioned cookie copied
 * with `cookies.set` is silently widened to every site, which is the opposite of what a partition is for.
 *
 * A cookie that cannot come over is a named case, not a silent drop:
 *   expired      - dead in the source browser too;
 *   app-bound    - `v20`, sealed to the browser (counted, never attempted);
 *   undecryptable- a genuine failure (a broken row, an unexpected scheme).
 */
import type { SourceIo } from './sources'
import { decryptGcmValue, isAppBound, stripHostDigest } from './chromium-crypto'

export interface ChromiumCookieRow {
  host_key: string
  name: string
  value: string
  encrypted_value: Uint8Array | null
  path: string
  expires_utc: number | bigint
  is_secure: number | bigint
  is_httponly: number | bigint
  samesite: number | bigint
  has_expires: number | bigint
  priority: number | bigint
  source_scheme: number | bigint
  source_port: number | bigint
  top_frame_site_key: string
  /** Schema 21+ (Chrome 125); older rows count as same-site. */
  has_cross_site_ancestor?: number | bigint
}

/** A cookie as `Network.setCookie` takes it (`Network.CookieParam`). */
export interface ImportedCookie {
  url: string
  name: string
  value: string
  domain?: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
  /** Seconds since the epoch; absent for a session cookie. */
  expires?: number
  priority: 'Low' | 'Medium' | 'High'
  sourceScheme: 'Unset' | 'NonSecure' | 'Secure'
  sourcePort: number
  partitionKey?: { topLevelSite: string; hasCrossSiteAncestor: boolean }
}

export type CookieSkip = 'expired' | 'app-bound' | 'undecryptable'

/** Microseconds between 1601-01-01 (Chromium's epoch) and 1970-01-01, in microseconds. */
const EPOCH_DELTA_US = 11_644_473_600_000_000n

export const chromiumTimeToUnixSeconds = (us: number | bigint): number =>
  Number((BigInt(us) - EPOCH_DELTA_US) / 1000n) / 1000

const SAMESITE: Record<number, ImportedCookie['sameSite']> = { 0: 'None', 1: 'Lax', 2: 'Strict' }
const PRIORITY: Record<number, ImportedCookie['priority']> = { 0: 'Low', 1: 'Medium', 2: 'High' }
const SCHEME: Record<number, ImportedCookie['sourceScheme']> = {
  0: 'Unset',
  1: 'NonSecure',
  2: 'Secure'
}

/**
 * One row to `Network.setCookie`'s parameters, or the reason it is not brought.
 *
 * `decrypt` is called only for a value that is actually encrypted; app-bound values are recognised first
 * so "we cannot decrypt this by design" is never reported as a decryption failure.
 */
export const toCookieParam = (
  row: ChromiumCookieRow,
  decrypt: (row: ChromiumCookieRow) => string | null,
  nowSeconds = Date.now() / 1000
): ImportedCookie | CookieSkip => {
  const persistent = Number(row.has_expires) !== 0
  // Session cookies can hold sign-ins; keep them session cookies instead of dropping them.
  const expires = persistent ? chromiumTimeToUnixSeconds(row.expires_utc) : undefined
  if (expires !== undefined && expires <= nowSeconds) return 'expired'

  const encrypted = row.encrypted_value === null ? null : Buffer.from(row.encrypted_value)
  let value = row.value
  if (value === '' && encrypted !== null && encrypted.length > 0) {
    if (isAppBound(encrypted)) return 'app-bound'
    const plain = decrypt(row)
    if (plain === null) return 'undecryptable'
    value = plain
  }

  const hostOnly = !row.host_key.startsWith('.')
  const host = row.host_key.replace(/^\./, '')
  const secure = Number(row.is_secure) !== 0
  const port = Number(row.source_port)
  // SameSite=None requires Secure; Chromium would have refused it otherwise.
  const sameSite = SAMESITE[Number(row.samesite)] === 'None' && !secure ? undefined : SAMESITE[Number(row.samesite)]
  const portSuffix = port > 0 && port !== (secure ? 443 : 80) ? `:${port}` : ''
  return {
    url: `${secure ? 'https' : 'http'}://${host}${portSuffix}${row.path || '/'}`,
    name: row.name,
    value,
    // Omitting domain makes a host-only cookie, which `__Host-` cookies require.
    ...(hostOnly ? {} : { domain: row.host_key }),
    path: row.path || '/',
    secure,
    httpOnly: Number(row.is_httponly) !== 0,
    ...(sameSite === undefined ? {} : { sameSite }),
    ...(expires === undefined ? {} : { expires }),
    priority: PRIORITY[Number(row.priority)] ?? 'Medium',
    sourceScheme: SCHEME[Number(row.source_scheme)] ?? 'Unset',
    sourcePort: port,
    // A partitioned cookie keeps its partition: a site's sign-in inside another site, a clearance
    // cookie, a widget - not widened to every site.
    ...(row.top_frame_site_key === ''
      ? {}
      : {
          partitionKey: {
            topLevelSite: row.top_frame_site_key,
            hasCrossSiteAncestor: Number(row.has_cross_site_ancestor ?? 0) !== 0
          }
        })
  }
}

/** A cookie's identity: name, domain, path and partition. */
export const cookieIdentity = (cookie: ImportedCookie): string => {
  const domain = cookie.domain ?? new URL(cookie.url).hostname
  return [
    cookie.name,
    domain,
    cookie.path,
    cookie.partitionKey?.topLevelSite ?? '',
    cookie.partitionKey?.hasCrossSiteAncestor === true ? '1' : '0'
  ].join('\t')
}

/** Second-level labels under a country code that are a public suffix of their own (co.uk, com.cn). */
const SECOND_LEVEL: Record<string, true> = {
  co: true,
  com: true,
  net: true,
  org: true,
  gov: true,
  edu: true,
  ac: true,
  ne: true,
  or: true,
  go: true
}

/** A host's site (its registrable domain, near enough for a count without the public suffix list). */
export const siteOf = (host: string): string => {
  const name = host.replace(/^\./, '').toLowerCase()
  if (/^[\d.]+$/.test(name) || name.includes(':')) return name
  const labels = name.split('.')
  if (labels.length <= 2) return name
  const take = labels[labels.length - 1]?.length === 2 && SECOND_LEVEL[labels[labels.length - 2] ?? ''] === true ? 3 : 2
  return labels.slice(-take).join('.')
}

/** Cookie DB locations, newest written last; both can exist after Chromium moved the file to `Network/`. */
export const cookiesDbCandidates = (profile: string): string[] => [
  `${profile}\\Cookies`,
  `${profile}\\Network\\Cookies`
]

/** The cookie database that holds something, preferring the one written last. */
export const cookiesDb = (profile: string, io: Pick<SourceIo, 'exists' | 'mtime'>): string | null => {
  const found = cookiesDbCandidates(profile)
    .filter((path) => io.exists(path))
    .sort((a, b) => io.mtime(b) - io.mtime(a))
  return found[0] ?? null
}

/** A decryptor for one source profile, with the schema's host-digest rule already decided. */
export const cookieDecryptor =
  (key: Buffer, options: { hostDigest: boolean }) =>
  (row: ChromiumCookieRow): string | null => {
    try {
      const encrypted = Buffer.from(row.encrypted_value ?? new Uint8Array())
      if (encrypted.length === 0) return ''
      const plain = decryptGcmValue(encrypted, key)
      return (options.hostDigest ? stripHostDigest(plain, row.host_key) : plain).toString('utf8')
    } catch {
      return null
    }
  }

/** The calls the reader needs from a database handle: one statement, run, close. */
export interface CookieStatement {
  setReadBigInts?: (enabled: boolean) => void
  all: () => unknown[]
}

export interface CookieDatabase {
  prepare: (sql: string) => CookieStatement
  close: () => void
}

/** The columns of a row as a plain object; the driver's row is structurally a record. */
const asRow = (raw: unknown): ChromiumCookieRow | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const row = raw as Record<string, unknown>
  if (typeof row.host_key !== 'string' || typeof row.name !== 'string') return null
  return {
    host_key: row.host_key,
    name: row.name,
    value: typeof row.value === 'string' ? row.value : '',
    encrypted_value: row.encrypted_value instanceof Uint8Array ? row.encrypted_value : null,
    path: typeof row.path === 'string' ? row.path : '/',
    expires_utc: typeof row.expires_utc === 'bigint' ? row.expires_utc : Number(row.expires_utc ?? 0),
    is_secure: Number(row.is_secure ?? 0),
    is_httponly: Number(row.is_httponly ?? 0),
    samesite: Number(row.samesite ?? 0),
    has_expires: Number(row.has_expires ?? 0),
    priority: Number(row.priority ?? 1),
    source_scheme: Number(row.source_scheme ?? 0),
    source_port: Number(row.source_port ?? 0),
    top_frame_site_key: typeof row.top_frame_site_key === 'string' ? row.top_frame_site_key : '',
    has_cross_site_ancestor: Number(row.has_cross_site_ancestor ?? 0)
  }
}

/** Every row's columns, and the schema version that decides the host-digest rule. */
export interface CookieTable {
  rows: ChromiumCookieRow[]
  /** Cookie DB schema version; 24 (Chrome 130) began prefixing plaintext with the host digest. */
  schema: number
}

/**
 * Read the table from a snapshot.
 *
 * `has_cross_site_ancestor` only exists from schema 21; the column set is checked rather than assumed,
 * because selecting a missing column fails the whole read and would make an older profile look broken.
 */
export const readCookieTable = (db: CookieDatabase): CookieTable => {
  let schema = 0
  try {
    const meta = db.prepare(`SELECT value FROM meta WHERE key = 'version'`).all()
    const schemaVersion = meta[0] as { value?: unknown } | undefined
    schema = Number(schemaVersion?.value ?? 0)
  } catch {
    // A cookie database old enough to have no `meta` table: schema 0 means no host digest.
  }
  const columns = new Set(
    db.prepare('PRAGMA table_info(cookies)').all().flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null || !('name' in entry)) return []
      const name = entry.name
      return typeof name === 'string' ? [name] : []
    })
  )
  const statement = db.prepare(
    `SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly,
      samesite, has_expires, priority, source_scheme, source_port, top_frame_site_key
      ${columns.has('has_cross_site_ancestor') ? ', has_cross_site_ancestor' : ''} FROM cookies`
  )
  statement.setReadBigInts?.(true)
  const rows = statement.all().flatMap((raw) => {
    const row = asRow(raw)
    return row === null ? [] : [row]
  })
  return { rows, schema }
}
