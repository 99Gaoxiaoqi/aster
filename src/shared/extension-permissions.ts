/**
 * chrome.permissions as Chrome reckons it: what an extension holds is its manifest's required
 * permissions and hosts (content scripts' matches among them) and the optional ones the user
 * granted it. Plain functions over a manifest and the granted set, for main and tests.
 */

export interface PermissionSet {
  permissions: string[]
  origins: string[]
}

/** Key written into a managed extension's manifest for optional grants, as Chrome's loader reads it. */
export const GRANTED_KEY = 'aster_granted'

interface PermissionsManifest {
  permissions?: unknown
  optional_permissions?: unknown
  host_permissions?: unknown
  optional_host_permissions?: unknown
  content_scripts?: unknown
  [GRANTED_KEY]?: unknown
}

export const EMPTY_SET: PermissionSet = { permissions: [], origins: [] }

export const isHostPattern = (p: string): boolean => p === '<all_urls>' || p.includes('://')

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []

const unique = (xs: string[]): string[] => [...new Set(xs)]

/** A set read from anything (a call's argument, a saved record): its strings, each once. */
export function permissionSet(v: unknown): PermissionSet {
  const o = (v && typeof v === 'object' ? v : {}) as { permissions?: unknown; origins?: unknown }
  return { permissions: unique(strings(o.permissions)), origins: unique(strings(o.origins)) }
}

/** What was written into the manifest (GRANTED_KEY), as a set. */
export function writtenGrants(manifest: PermissionsManifest): PermissionSet {
  return permissionSet(manifest[GRANTED_KEY])
}

/** What the extension asks for (required, held from install) and may ask for later (optional). */
export function declaredPermissions(manifest: PermissionsManifest): {
  required: PermissionSet
  optional: PermissionSet
} {
  const written = writtenGrants(manifest)
  const permissions = strings(manifest.permissions)
  const optional = strings(manifest.optional_permissions)
  const scripts = Array.isArray(manifest.content_scripts)
    ? (manifest.content_scripts as { matches?: unknown }[]).flatMap((s) => strings(s?.matches))
    : []
  return {
    required: {
      permissions: unique(permissions.filter((p) => !isHostPattern(p) && !written.permissions.includes(p))),
      origins: unique(
        [...strings(manifest.host_permissions), ...permissions.filter(isHostPattern)]
          .filter((p) => !written.origins.includes(p))
          .concat(scripts)
      )
    },
    optional: {
      permissions: unique(optional.filter((p) => !isHostPattern(p))),
      origins: unique([...strings(manifest.optional_host_permissions), ...optional.filter(isHostPattern)])
    }
  }
}

interface Pattern {
  all: boolean
  scheme: string
  host: string
  subdomains: boolean
  port: string
  path: string
}

const SCHEMES = ['http', 'https', 'ws', 'wss', 'ftp', 'file', 'urn', 'chrome-extension']
const STAR_SCHEMES = ['http', 'https', 'ws', 'wss']
const ALL_URL_SCHEMES = ['http', 'https', 'ws', 'wss', 'ftp', 'file', 'urn']

/** A match pattern's parts, or null for one Chrome would refuse. */
export function parsePattern(p: string): Pattern | null {
  if (p === '<all_urls>') return { all: true, scheme: '*', host: '*', subdomains: true, port: '*', path: '/*' }
  const m = /^(\*|[a-z][a-z0-9+.-]*):\/\/([^/]*)(\/.*)$/i.exec(p)
  if (!m) return null
  const scheme = m[1]!.toLowerCase()
  if (scheme !== '*' && !SCHEMES.includes(scheme)) return null
  let hostPort = m[2]!.toLowerCase()
  const path = m[3]!
  if (scheme === 'file') {
    if (hostPort !== '') return null
    return { all: false, scheme, host: '', subdomains: false, port: '*', path }
  }
  if (!hostPort) return null
  let port = '*'
  const colon = /:(\*|\d+)$/.exec(hostPort)
  if (colon) {
    port = colon[1]!
    hostPort = hostPort.slice(0, -colon[0].length)
  }
  let subdomains = false
  let host = hostPort
  if (host === '*') subdomains = true
  else if (host.startsWith('*.')) {
    subdomains = true
    host = host.slice(2)
  }
  if (!host || (host !== '*' && host.includes('*'))) return null
  return { all: false, scheme, host, subdomains, port, path }
}

const SPECIAL_REGEX_CHARS = new Set(['.', '*', '+', '?', '^', '$', '{', '}', '(', ')', '|', '[', ']', String.fromCharCode(92)])
const globToRegExp = (glob: string): RegExp => {
  const escaped = glob
    .split('*')
    .map((part) =>
      [...part]
        .map((ch) => (SPECIAL_REGEX_CHARS.has(ch) ? String.fromCharCode(92) + ch : ch))
        .join('')
    )
    .join('.*')
  return new RegExp(`^${escaped}$`)
}

/** Whether every address `inner` matches, `outer` matches too (Chrome's URLPattern::Contains). */
export function patternContains(outer: string, inner: string): boolean {
  const a = parsePattern(outer)
  const b = parsePattern(inner)
  if (!a || !b) return false
  if (a.all) return b.all || ALL_URL_SCHEMES.includes(b.scheme) || b.scheme === '*'
  if (b.all) return false
  const schemesOf = (p: Pattern) => (p.scheme === '*' ? STAR_SCHEMES : [p.scheme])
  const aSchemes = schemesOf(a)
  if (!schemesOf(b).every((s) => aSchemes.includes(s))) return false
  if (a.host !== '*') {
    if (b.host === '*') return false
    if (a.subdomains) {
      if (b.host !== a.host && !b.host.endsWith(`.${a.host}`)) return false
    } else if (b.subdomains || b.host !== a.host) return false
  }
  if (a.port !== '*' && a.port !== b.port) return false
  return globToRegExp(a.path).test(b.path)
}

/** Whether `pattern` is within one of `patterns`. */
export const covered = (patterns: string[], pattern: string): boolean =>
  patterns.some((p) => patternContains(p, pattern))

/** What it holds: required permissions and hosts plus grants still listed as optional. */
export function heldPermissions(manifest: PermissionsManifest, granted: PermissionSet): PermissionSet {
  const { required, optional } = declaredPermissions(manifest)
  return {
    permissions: unique([
      ...required.permissions,
      ...granted.permissions.filter((p) => optional.permissions.includes(p))
    ]),
    origins: unique([...required.origins, ...granted.origins.filter((o) => covered(optional.origins, o))])
  }
}

/** Of the granted set, what still counts (listed as optional): kept, written, shown. */
export function grantedOptional(manifest: PermissionsManifest, granted: PermissionSet): PermissionSet {
  const { optional } = declaredPermissions(manifest)
  return {
    permissions: granted.permissions.filter((p) => optional.permissions.includes(p)),
    origins: granted.origins.filter((o) => covered(optional.origins, o))
  }
}

/** chrome.permissions.contains: every permission and host asked about is held. */
export function containsAll(held: PermissionSet, asked: PermissionSet): boolean {
  return (
    asked.permissions.every((p) => held.permissions.includes(p)) &&
    asked.origins.every((o) => covered(held.origins, o))
  )
}

export const ERRORS = {
  unlisted: 'Only permissions specified in the manifest may be requested.',
  required: 'You cannot remove required permissions.',
  gesture: 'This function must be called during a user gesture',
  pattern: (p: string) => `Invalid url pattern '${p}'`
}

/** A host pattern Chrome would not take: the error to throw. */
export function badPattern(set: PermissionSet): string | null {
  const bad = set.origins.find((o) => !parsePattern(o))
  return bad === undefined ? null : ERRORS.pattern(bad)
}

/** chrome.permissions.request, before asking: an error, or what is still missing. */
export function toRequest(
  manifest: PermissionsManifest,
  granted: PermissionSet,
  asked: PermissionSet
): { error: string } | { missing: PermissionSet } {
  const pattern = badPattern(asked)
  if (pattern) return { error: pattern }
  const { required, optional } = declaredPermissions(manifest)
  const listed = {
    permissions: [...required.permissions, ...optional.permissions],
    origins: [...required.origins, ...optional.origins]
  }
  if (!containsAll(listed, asked)) return { error: ERRORS.unlisted }
  const held = heldPermissions(manifest, granted)
  return {
    missing: {
      permissions: asked.permissions.filter((p) => !held.permissions.includes(p)),
      origins: asked.origins.filter((o) => !covered(held.origins, o))
    }
  }
}

export const isEmpty = (set: PermissionSet): boolean =>
  set.permissions.length === 0 && set.origins.length === 0

/** The granted set with `more` added (a host within one already granted adds nothing). */
export function addGrants(granted: PermissionSet, more: PermissionSet): PermissionSet {
  const origins = [...granted.origins]
  for (const o of more.origins) {
    if (covered(origins, o)) continue
    for (let i = origins.length - 1; i >= 0; i--) if (patternContains(o, origins[i]!)) origins.splice(i, 1)
    origins.push(o)
  }
  return { permissions: unique([...granted.permissions, ...more.permissions]), origins }
}

/** chrome.permissions.remove: an error (a required one), or the granted set without what's removed. */
export function toRemove(
  manifest: PermissionsManifest,
  granted: PermissionSet,
  asked: PermissionSet
): { error: string } | { granted: PermissionSet; removed: PermissionSet } {
  const pattern = badPattern(asked)
  if (pattern) return { error: pattern }
  const { required } = declaredPermissions(manifest)
  if (
    asked.permissions.some((p) => required.permissions.includes(p)) ||
    asked.origins.some((o) => covered(required.origins, o))
  )
    return { error: ERRORS.required }
  const current = grantedOptional(manifest, granted)
  const removed: PermissionSet = {
    permissions: current.permissions.filter((p) => asked.permissions.includes(p)),
    origins: current.origins.filter((o) => asked.origins.some((r) => patternContains(r, o)))
  }
  return {
    granted: {
      permissions: granted.permissions.filter((p) => !removed.permissions.includes(p)),
      origins: granted.origins.filter((o) => !removed.origins.includes(o))
    },
    removed
  }
}

/** What to write into a managed folder's manifest (GRANTED_KEY): grants not already required. */
export function grantsToWrite(manifest: PermissionsManifest, granted: PermissionSet): PermissionSet {
  const { required } = declaredPermissions(manifest)
  const g = grantedOptional(manifest, granted)
  return {
    permissions: g.permissions.filter((p) => !required.permissions.includes(p)).sort(),
    origins: g.origins.filter((o) => !covered(required.origins, o)).sort()
  }
}

/** The manifest with `grants` written in (and what was written before taken out). */
export function withGrants<M extends PermissionsManifest>(manifest: M, grants: PermissionSet): M {
  const before = writtenGrants(manifest)
  const out: M = { ...manifest }
  const perms = strings(manifest.permissions).filter((p) => !before.permissions.includes(p))
  const hosts = strings(manifest.host_permissions).filter((p) => !before.origins.includes(p))
  out.permissions = unique([...perms, ...grants.permissions])
  out.host_permissions = unique([...hosts, ...grants.origins])
  if (!grants.origins.length && !hosts.length) delete out.host_permissions
  if (!grants.permissions.length && !perms.length) delete out.permissions
  if (isEmpty(grants)) delete out[GRANTED_KEY]
  else out[GRANTED_KEY] = grants
  return out
}

export const sameSet = (a: PermissionSet, b: PermissionSet): boolean =>
  JSON.stringify([[...a.permissions].sort(), [...a.origins].sort()]) ===
  JSON.stringify([[...b.permissions].sort(), [...b.origins].sort()])
