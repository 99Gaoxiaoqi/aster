/**
 * Remote access (Settings › Remote access): an agent on another computer drives this browser
 * through a Cloudflare tunnel and a secret key.
 *
 * The pure part, imported by the main process, the preload and the settings surface. No Electron
 * and no I/O: everything here is a value or a decision, so the rules a security-sensitive feature
 * depends on can be read and tested without starting a browser.
 *
 * Three decisions are written down here rather than in prose elsewhere:
 *
 *   The tool list is an allowlist. A remote session may list and drive tabs in its own Profile and
 *   nothing else. Skills, the built-in agent's external MCP servers, `fetch_page` and any tool a
 *   later build adds are refused unless they appear in `REMOTE_TOOL_SPECS` - the failure mode of a
 *   denylist is that the next feature arrives enabled.
 *
 *   Addresses are http(s) or `about:blank`. `file:` reaches this computer's disk, `aster:` reaches
 *   the browser's own pages and `javascript:`/`data:` are code wearing a URL, so none of them is a
 *   page a remote agent may open.
 *
 *   The profile is part of the state, not a setting hidden in a connection. Choosing another one
 *   ends every remote session, because a session that kept running would still be driving the tabs
 *   it was opened on.
 */

/** How the link reaches this computer: Cloudflare's quick link (new each start), or your own tunnel. */
export const REMOTE_TUNNELS = ['quick', 'named'] as const
export type RemoteTunnel = (typeof REMOTE_TUNNELS)[number]

/** Turn off after this many hours unused; 0 means never. */
export const REMOTE_AUTO_OFF = [1, 8, 24, 72, 0] as const
export const DEFAULT_REMOTE_AUTO_OFF = 24

/** The name the setup snippets give the server in the agent's settings. */
export const REMOTE_MCP_NAME = 'aster-remote'

/** The path the MCP server answers on. */
export const REMOTE_MCP_PATH = '/mcp'

/** Choosing this Profile makes a new, empty one for remote use. */
export const NEW_REMOTE_PROFILE = 'new'

/** Where remote access is, for Settings. */
export type RemoteStatus = 'off' | 'starting' | 'on' | 'error'

export interface RemoteState {
  /** The switch. */
  enabled: boolean
  status: RemoteStatus
  /** While starting: fetching cloudflared (with its share done, 0-1), or connecting. */
  step: 'download' | 'connect' | null
  progress: number | null
  /** What went wrong (status 'error'), in the UI's language. */
  error: string | null
  /** The Profile remote agents use; null until one is chosen. */
  profileId: string | null
  /** The Profile this app made for remote use; null if none. */
  ownProfileId: string | null
  tunnel: RemoteTunnel
  /** Your own tunnel's public hostname (named tunnel). */
  hostname: string
  /** Whether your own tunnel's token is saved. */
  hasTunnelToken: boolean
  /** The address to give the agent: the tunnel's, once it is up. */
  publicUrl: string | null
  /** The address on this computer (for a client that runs here). */
  localUrl: string | null
  autoOffHours: number
  /** Remote agents connected now. */
  sessions: number
  /** The per-device keys, as Settings lists them; never their secrets. */
  keys: RemoteKeyInfo[]
  /** This computer can keep the key encrypted (Electron's safeStorage). */
  canEncrypt: boolean
}

/**
 * One key per device: a phone, a laptop, a colleague's agent. Each can be named, revoked on its own
 * (ending only the sessions it opened), and remembers the addresses it was used from so a new one
 * can be pointed out.
 */
export interface RemoteKey {
  id: string
  name: string
  /** 32 random bytes, base64url. Never leaves the main process except through Show/Copy. */
  token: string
  createdAt: number
  lastUsedAt: number | null
  lastIp: string | null
  /** The addresses it has been used from (the latest last); one not here is a new source. */
  knownIps: string[]
}

/** A key as Settings shows it: no secret; `newIp` while a new source waits to be looked at. */
export interface RemoteKeyInfo {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number | null
  lastIp: string | null
  /** Used from an address it never was before, and you haven't said it's you yet. */
  newIp: string | null
}

/** A key just added: its secret, given to Settings this once. */
export interface NewRemoteKey {
  state: RemoteState
  id: string
  token: string
}

/** The addresses a key remembers (the oldest forgotten past this). */
export const MAX_KNOWN_IPS = 50
/** A key's longest name. */
export const MAX_KEY_NAME = 60

/** A name as typed: one line, no control characters, MAX_KEY_NAME at most. */
export function cleanKeyName(input: unknown): string {
  if (typeof input !== 'string') return ''
  return input
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_KEY_NAME)
}

/** A name for a key not given one: `name(n)` for the lowest n no key is called. */
export function defaultKeyName(keys: readonly { name: string }[], name: (n: number) => string): string {
  const taken = new Set(keys.map((key) => key.name))
  let n = 1
  while (taken.has(name(n))) n++
  return name(n)
}

/** A key as made: never used yet, from nowhere. */
export function makeKey(fields: { id: string; name: string; token: string; now: number }): RemoteKey {
  return {
    id: fields.id,
    name: fields.name,
    token: fields.token,
    createdAt: fields.now,
    lastUsedAt: null,
    lastIp: null,
    knownIps: []
  }
}

/**
 * The keys as kept, from what the secrets file held: today's list (anything malformed left out), or
 * before keys were per device, its one `token` as the first key, so agents set up with it keep working.
 */
export function keysFrom(kept: unknown, migrated: { id: string; name: string; now: number }): RemoteKey[] {
  const raw = (kept ?? {}) as { keys?: unknown; token?: unknown }
  if (Array.isArray(raw.keys)) {
    return raw.keys.flatMap((entry: Partial<RemoteKey>) =>
      entry !== null && typeof entry === 'object' && typeof entry.id === 'string' && entry.id !== '' && typeof entry.token === 'string' && entry.token !== ''
        ? [
            {
              id: entry.id,
              name: cleanKeyName(entry.name) || migrated.name,
              token: entry.token,
              createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : migrated.now,
              lastUsedAt: typeof entry.lastUsedAt === 'number' ? entry.lastUsedAt : null,
              lastIp: typeof entry.lastIp === 'string' ? entry.lastIp : null,
              knownIps: Array.isArray(entry.knownIps)
                ? entry.knownIps.filter((ip): ip is string => typeof ip === 'string')
                : []
            }
          ]
        : []
    )
  }
  if (typeof raw.token === 'string' && raw.token !== '') {
    return [makeKey({ id: migrated.id, name: migrated.name, token: raw.token, now: migrated.now })]
  }
  return []
}

/**
 * A request with `key` from `ip`: when and where it was last used, the address remembered. `isNew`:
 * never used from there before (a key's first use too) - once per address, never again for it.
 */
export function noteKeyUse(key: RemoteKey, ip: string, now: number): { key: RemoteKey; isNew: boolean } {
  const isNew = !key.knownIps.includes(ip)
  const knownIps = isNew ? [...key.knownIps, ip].slice(-MAX_KNOWN_IPS) : key.knownIps
  return { key: { ...key, lastUsedAt: now, lastIp: ip, knownIps }, isNew }
}

/** What Settings is shown of a key. */
export function keyInfo(key: RemoteKey, newIp: string | null): RemoteKeyInfo {
  return {
    id: key.id,
    name: key.name,
    createdAt: key.createdAt,
    lastUsedAt: key.lastUsedAt,
    lastIp: key.lastIp,
    newIp
  }
}

export interface RemoteToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema: {
    readonly type: 'object'
    readonly properties: Readonly<Record<string, unknown>>
    readonly required?: readonly string[]
    readonly additionalProperties: false
  }
}

/**
 * What a remote agent may call: the browser's tabs, and nothing that runs on this computer.
 *
 * Descriptions are the text the remote model reads, so they say what the tool does not: every one
 * of them is confined to the Profile the session was opened for.
 */
export const REMOTE_TOOL_SPECS: readonly RemoteToolSpec[] = [
  {
    name: 'list_tabs',
    description:
      'List the tabs this remote session may read: tabs it opened in its Profile, plus the user’s current foreground active tab. Other Profiles, private tabs and non-active user tabs are not listed.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'read_tab',
    description:
      'Read the visible text of a tab this remote session may access. Pass the tab id from list_tabs; omitting it is refused rather than guessing which tab is meant.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab id from list_tabs.' },
        maxChars: { type: 'number', description: 'Maximum text length. Defaults to 24000.' }
      },
      required: ['tabId'],
      additionalProperties: false
    }
  },
  {
    name: 'screenshot_tab',
    description: 'Capture what one tab this remote session may access currently looks like.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'number', description: 'Tab id from list_tabs.' } },
      required: ['tabId'],
      additionalProperties: false
    }
  },
  {
    name: 'open_tab',
    description:
      'Open an http(s) address in a background tab in this remote session’s Profile. `about:blank` is also allowed; no local file or browser page is.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute http(s) URL.' },
        group: { type: 'string', description: 'Short task label. Defaults to "Remote".' }
      },
      required: ['url'],
      additionalProperties: false
    }
  },
  {
    name: 'navigate_tab',
    description: 'Point one of this remote session’s own tabs at an http(s) address.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'A tab this session opened.' },
        url: { type: 'string', description: 'Absolute http(s) URL.' }
      },
      required: ['tabId', 'url'],
      additionalProperties: false
    }
  },
  {
    name: 'close_tab',
    description: 'Close one of this remote session’s own tabs when it is no longer needed.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'number', description: 'A tab this session opened.' } },
      required: ['tabId'],
      additionalProperties: false
    }
  }
]

export const REMOTE_TOOL_NAMES: ReadonlySet<string> = new Set(REMOTE_TOOL_SPECS.map((spec) => spec.name))

/** A JSON-RPC error a refused call is answered with (invalid params: no such tool here). */
export const REMOTE_REFUSED_CODE = -32602

/** Whether `url` is a page a remote agent may open: http(s), or the blank page. */
export function isRemoteWebAddress(url: unknown): boolean {
  if (typeof url !== 'string') return false
  if (url.trim() === 'about:blank') return true
  try {
    const protocol = new URL(url).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Why a remote `tools/call` is refused, or null when it may go ahead.
 *
 * Both halves are deliberately closed: a tool not in the list is refused before its arguments are
 * looked at, and a tool that opens a page is refused unless the page is a web address. A future
 * tool call carrying local file paths is refused by the `files`/`path` check even though no current
 * tool uploads anything - the point is that "uploads" cannot arrive as a side effect.
 */
export function remoteRefusal(name: unknown, args: unknown): string | null {
  const tool = typeof name === 'string' ? name : ''
  if (!REMOTE_TOOL_NAMES.has(tool)) {
    return `${tool || 'That tool'} isn’t available over remote access: only web-page tools are.`
  }
  const input = args !== null && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
  if (Object.hasOwn(input, 'files') || Object.hasOwn(input, 'path') || Object.hasOwn(input, 'file')) {
    return 'Local files aren’t available over remote access.'
  }
  const opens = tool === 'navigate_tab' || (tool === 'open_tab' && input.url !== undefined)
  if (opens && !isRemoteWebAddress(input.url)) {
    return 'Only web addresses (http:// or https://) can be opened over remote access.'
  }
  return null
}

/**
 * Whether choosing `profileId` needs the sign-in warning: any Profile but the one made for remote
 * use may be signed in to sites, and everyone with the link would come with it.
 */
export function needsSignInWarning(profileId: string, ownProfileId: string | null): boolean {
  return profileId !== NEW_REMOTE_PROFILE && profileId !== ownProfileId
}

/** The MCP endpoint of a base address (no doubled trailing slash). */
export function mcpEndpoint(base: string): string {
  return `${base.replace(/\/+$/, '')}${REMOTE_MCP_PATH}`
}

/** Ready-to-paste setup for common agents: Claude Code's command, and the generic JSON. */
export function remoteSnippets(base: string, token: string): { claudeCode: string; json: string } {
  const url = mcpEndpoint(base)
  const header = `Authorization: Bearer ${token}`
  return {
    claudeCode: `claude mcp add --transport http ${REMOTE_MCP_NAME} ${url} --header "${header}"`,
    json: JSON.stringify(
      {
        mcpServers: {
          [REMOTE_MCP_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } }
        }
      },
      null,
      2
    )
  }
}

/** A public hostname as pasted ("https://aster.example.com/"), as a bare host; '' if not one. */
export function cleanHostname(input: string): string {
  const text = input.trim()
  if (text === '') return ''
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`)
    // A single label is a machine name, not a public hostname: Cloudflare cannot route it, and
    // accepting it would store a value that can never connect.
    return /^[a-z0-9.-]+$/i.test(url.hostname) && url.hostname.includes('.') ? url.hostname : ''
  } catch {
    return ''
  }
}

/** A tunnel token as Cloudflare shows it: the token alone, or the whole `cloudflared … --token <…>` line. */
export function tunnelTokenFrom(input: string): string | null {
  const token = /--token\s+(\S+)/.exec(input)?.[1] ?? input.trim()
  if (token === '') return ''
  return /^[A-Za-z0-9+/=_-]{20,}$/.test(token) ? token : null
}
