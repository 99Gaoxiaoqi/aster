/**
 * Remote access's HTTP server: MCP's Streamable HTTP on 127.0.0.1, carried to the internet by the
 * tunnel.
 *
 * Four boundaries are here, and each one is a refusal rather than a hope:
 *
 *   The key. Every request carries `Authorization: Bearer <key>`, compared in constant time. A
 *   caller that keeps getting it wrong is made to wait (exponentially, up to five minutes), and the
 *   key is never logged.
 *
 *   The origin. A browser page sends `Origin`; an agent on another computer does not. A request
 *   from any origin other than one this app explicitly allows is refused, which is what stops a
 *   page the user visits from reaching the local port through DNS rebinding.
 *
 *   The method surface. Only the handshake, `ping`, `tools/list`, `tools/call` and
 *   `logging/setLevel` are answered. Resources and prompts are not part of remote access, and an
 *   unknown method is refused as one rather than passed to a handler that might grow a new one.
 *
 *   The tools. `remoteRefusal` (shared/remote.ts) decides what a session may call; this server
 *   answers a refused call itself, so it never reaches the browser at all.
 *
 * Kept free of Electron: what the server opens a session with and where it logs are given.
 */

import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

import { REMOTE_MCP_PATH, REMOTE_REFUSED_CODE, remoteRefusal, type RemoteKey } from '../shared/remote'
import type { RemoteToolSession } from './remote-tools'
import { ownerForExternal } from './tab-owner'

/** The path the server answers on. */
export const REMOTE_SERVER_PATH = REMOTE_MCP_PATH

/** What the server opens a session with: one Profile's tabs, and the audit sink. */
export interface RemoteSessionFactory {
  (client: string, sessionId: string, keyId: string): RemoteToolSession
}

export interface RemoteServerOptions {
  /** The per-device keys requests may carry; empty means none is accepted. */
  keys?(): readonly RemoteKey[]
  /** The single key requests must carry (before per-device keys); null means none is accepted. */
  token?(): string | null
  /** Origins a browser may call from. Empty: no page may reach the port, only agents. */
  allowedOrigins(): string[]
  open: RemoteSessionFactory
  /** A line for main.log and the audit log (never the key). */
  log(text: string): void
  /** A request with the right key arrived: which key, and from which address. */
  used?(keyId: string, ip: string): void
  /** Sessions came or went. */
  changed?(): void
  clock?: () => number
  newSessionId?: () => string
}

/** Sessions at once: more is refused (a client stuck in a reconnect loop, or abuse). */
const MAX_SESSIONS = 8
/** The largest request body read. */
const MAX_BODY = 4 * 1024 * 1024
/** Wrong keys allowed before the caller must wait, and the longest wait. */
const FREE_FAILURES = 5
const MAX_WAIT_MS = 5 * 60_000
/** Callers remembered for their failures (oldest dropped past this). */
const MAX_CALLERS = 1_000

/** The protocol version this server speaks. */
export const REMOTE_PROTOCOL_VERSION = '2025-06-18'

/** Whether `given` is the key, in time that does not depend on where they differ. */
export function sameToken(given: string | null | undefined, expected: string | null): boolean {
  if (expected === null || typeof given !== 'string') return false
  const actual = Buffer.from(given)
  const wanted = Buffer.from(expected)
  if (actual.length !== wanted.length) {
    // timingSafeEqual needs equal lengths. Compare the key with itself so the length check cannot
    // be timed into a key-length oracle, then say no.
    timingSafeEqual(wanted, wanted)
    return false
  }
  return timingSafeEqual(actual, wanted)
}

/** The key in an Authorization header (`Bearer <key>`), or null. */
export function bearerToken(header: string | string[] | undefined): string | null {
  const value = Array.isArray(header) ? header[0] : header
  return /^Bearer\s+(\S+)\s*$/i.exec(value ?? '')?.[1] ?? null
}

/** How long a caller with `failures` wrong keys in a row waits: none at first, then doubling. */
export function waitAfter(failures: number): number {
  if (failures < FREE_FAILURES) return 0
  return Math.min(MAX_WAIT_MS, 1_000 * 2 ** (failures - FREE_FAILURES))
}

interface Caller {
  failures: number
  until: number
}

interface Entry {
  session: RemoteToolSession
  client: string
  /** Which key opened it: revoking that key ends only its sessions. */
  keyId: string
}

interface RpcRequest {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
}

/** A JSON-RPC id as the protocol allows it, or null when the message is a notification. */
const requestId = (body: RpcRequest): string | number | null => {
  const id = body.id
  if (typeof id === 'string' || typeof id === 'number') return id
  return null
}

/** The text block of a tool result: strings as themselves, everything else as JSON. */
const toolText = (value: unknown): string => {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

const sessionOf = (header: string | string[] | undefined): string | null => {
  const value = Array.isArray(header) ? header[0] : header
  return typeof value === 'string' && value !== '' ? value : null
}

export class RemoteServer {
  private server: Server | null = null
  private readonly sessions = new Map<string, Entry>()
  private readonly callers = new Map<string, Caller>()
  private readonly options: RemoteServerOptions
  private readonly newSessionId: () => string
  port: number | null = null

  constructor(options: RemoteServerOptions) {
    this.options = options
    this.newSessionId = options.newSessionId ?? randomUUID
  }

  /** Remote agents connected now. */
  get size(): number {
    return this.sessions.size
  }

  /** The owners of the sessions that are live in this process. */
  liveOwners(): string[] {
    return [...this.sessions.keys()].map((sessionId) => ownerForExternal(sessionId))
  }

  /** Listen on 127.0.0.1, on `port` if it is free, else on any free one. */
  async listen(port = 0): Promise<number> {
    const server = createServer((req, res) => {
      this.handle(req, res).catch((error: unknown) => {
        this.options.log(`request failed: ${error instanceof Error ? error.message : error}`)
        if (!res.headersSent) sendJson(res, 500, { error: 'internal error' })
        else res.destroy()
      })
    })
    const at = (candidate: number): Promise<number> => {
      const { promise, resolve, reject } = Promise.withResolvers<number>()
      server.once('error', reject)
      server.listen(candidate, '127.0.0.1', () => {
        server.off('error', reject)
        resolve((server.address() as AddressInfo).port)
      })
      return promise
    }
    this.port = await at(port).catch((error: NodeJS.ErrnoException) => {
      // The port kept from the last start may have been taken while Aster was closed; any free one
      // still gives the tunnel an address, and the local address is read back from the server.
      if (port === 0) throw error
      return at(0)
    })
    server.on('error', (error) => this.options.log(`server error: ${error.message}`))
    this.server = server
    return this.port
  }

  /** Sessions opened with one key (0 when none). */
  sizeOf(keyId: string): number {
    let count = 0
    for (const entry of this.sessions.values()) if (entry.keyId === keyId) count++
    return count
  }

  /** Sessions ended: all of them, or only those opened with `keyId` (a revoked key). */
  async closeSessions(keyId?: string): Promise<void> {
    const entries = [...this.sessions].filter(([, entry]) => keyId === undefined || entry.keyId === keyId)
    for (const [id] of entries) this.sessions.delete(id)
    await Promise.allSettled(
      entries.map(async ([id, entry]) => {
        this.options.log(`${entry.client} disconnected by Aster (session ${id.slice(0, 8)})`)
        await entry.session.close()
      })
    )
    if (entries.length > 0) this.options.changed?.()
  }

  async close(): Promise<void> {
    await this.closeSessions()
    const server = this.server
    this.server = null
    this.port = null
    if (server === null) return
    server.closeAllConnections()
    const { promise, resolve } = Promise.withResolvers<void>()
    server.close(() => resolve())
    await promise
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== REMOTE_SERVER_PATH) return sendJson(res, 404, { error: 'not found' })

    // A page sends Origin; an agent does not. Allowing only the app's own link (and by default no
    // origin at all) is what keeps a site from reaching this port through DNS rebinding.
    const origin = req.headers.origin
    if (origin !== undefined && !this.options.allowedOrigins().includes(origin)) {
      this.options.log(`refused a request from a web page (${origin.slice(0, 100)})`)
      return sendJson(res, 403, { error: 'forbidden origin' })
    }

    // Behind the tunnel every caller is cloudflared, so Cloudflare's own header names the client.
    const caller = String(req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress ?? '?')
    const now = this.options.clock?.() ?? Date.now()
    const record = this.callers.get(caller)
    if (record !== undefined && record.until > now) {
      res.setHeader('Retry-After', String(Math.ceil((record.until - now) / 1_000)))
      return sendJson(res, 429, { error: 'too many attempts' })
    }
    const key = this.keyFor(bearerToken(req.headers.authorization))
    if (key === null) {
      this.failed(caller, now)
      res.setHeader('WWW-Authenticate', 'Bearer')
      return sendJson(res, 401, { error: 'unauthorized' })
    }
    this.callers.delete(caller)
    this.options.used?.(key.id, caller)

    const id = sessionOf(req.headers['mcp-session-id'])
    if (req.method === 'DELETE') {
      if (id === null) return sendJson(res, 400, { error: 'no session' })
      await this.forget(id)
      res.writeHead(204).end()
      return
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, DELETE')
      return sendJson(res, 405, { error: 'method not allowed' })
    }

    const text = await readBody(req)
    if (text === null) return sendJson(res, 413, { error: 'request too large' })
    let body: RpcRequest
    try {
      const parsed: unknown = JSON.parse(text)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      body = parsed as RpcRequest
    } catch {
      return rpcError(res, 400, -32700, 'Parse error: Invalid JSON')
    }

    const messageId = requestId(body)
    const method = typeof body.method === 'string' ? body.method : ''

    // A notification takes no answer. `notifications/initialized` is the only one the protocol
    // needs; any other is accepted and ignored, as the transport requires.
    if (messageId === null) {
      res.writeHead(202).end()
      return
    }

    if (id !== null) {
      const entry = this.sessions.get(id)
      if (entry === undefined) return rpcError(res, 404, -32001, 'Session not found')
      return this.dispatch(res, entry, messageId, method, body.params)
    }

    if (method !== 'initialize') {
      return rpcError(res, 400, -32000, 'Bad Request: No valid session ID provided')
    }
    if (this.sessions.size >= MAX_SESSIONS) {
      this.options.log('refused a session: too many at once')
      return rpcError(res, 503, -32000, 'Too many remote sessions')
    }
    const sessionId = this.newSessionId()
    const client = clientNameOf(body.params)
    const session = this.options.open(client, sessionId, key.id)
    this.sessions.set(sessionId, { session, client, keyId: key.id })
    res.setHeader('mcp-session-id', sessionId)
    this.options.log(`${client} connected (session ${sessionId.slice(0, 8)})`)
    this.options.changed?.()
    return sendJson(res, 200, {
      jsonrpc: '2.0',
      id: messageId,
      result: {
        protocolVersion: REMOTE_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'aster-remote', version: '1' }
      }
    })
  }

  /** One request inside a session. Only the methods remote access has are answered. */
  private async dispatch(
    res: ServerResponse,
    entry: Entry,
    id: string | number,
    method: string,
    params: unknown
  ): Promise<void> {
    if (method === 'ping' || method === 'logging/setLevel') {
      return sendJson(res, 200, { jsonrpc: '2.0', id, result: {} })
    }
    if (method === 'tools/list') {
      return sendJson(res, 200, { jsonrpc: '2.0', id, result: { tools: entry.session.listTools() } })
    }
    if (method === 'tools/call') {
      const call = (params ?? {}) as { name?: unknown; arguments?: unknown }
      const reason = remoteRefusal(call.name, call.arguments)
      if (reason !== null) {
        this.options.log(`refused ${typeof call.name === 'string' ? call.name.slice(0, 80) : '?'} for ${entry.client}: ${reason}`)
        return rpcError(res, 200, REMOTE_REFUSED_CODE, reason, id)
      }
      const args = call.arguments !== null && typeof call.arguments === 'object' && !Array.isArray(call.arguments)
        ? (call.arguments as Record<string, unknown>)
        : {}
      try {
        const value = await entry.session.callTool(String(call.name), args)
        return sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: toolText(value) }] }
        })
      } catch (error) {
        // A tool failure is the tool's answer, not a protocol error: the model must be able to read
        // what went wrong and decide, which a dropped connection does not let it do.
        const message = error instanceof Error ? error.message : String(error)
        return sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: message }], isError: true }
        })
      }
    }
    const name = method.slice(0, 80)
    this.options.log(`refused ${name || 'a request'} for ${entry.client}: method not available remotely`)
    return rpcError(res, 200, -32601, `${name || 'That method'} isn’t available over remote access.`, id)
  }

  /** A session gone (the client ended it, or Aster did): out of the list and closed. */
  private async forget(sessionId: string): Promise<void> {
    const entry = this.sessions.get(sessionId)
    if (entry === undefined) return
    this.sessions.delete(sessionId)
    this.options.log(`${entry.client} disconnected (session ${sessionId.slice(0, 8)})`)
    this.options.changed?.()
    await entry.session.close()
  }

  /** The key a presented secret belongs to, or null. Every key is compared so time does not say which. */
  private keyFor(given: string | null): { id: string; token: string } | null {
    if (this.options.keys !== undefined) {
      let matched: { id: string; token: string } | null = null
      for (const key of this.options.keys()) {
        if (sameToken(given, key.token)) matched = { id: key.id, token: key.token }
      }
      return matched
    }
    const expected = this.options.token?.() ?? null
    return expected !== null && sameToken(given, expected) ? { id: 'default', token: expected } : null
  }

  /** A wrong key: counted, and past the free ones the caller waits. */
  private failed(caller: string, now: number): void {
    const record = this.callers.get(caller) ?? { failures: 0, until: 0 }
    record.failures += 1
    record.until = now + waitAfter(record.failures)
    this.callers.delete(caller)
    this.callers.set(caller, record)
    if (this.callers.size > MAX_CALLERS) {
      const oldest = this.callers.keys().next().value
      if (oldest !== undefined) this.callers.delete(oldest)
    }
    if (record.failures === 1 || record.failures === FREE_FAILURES) {
      this.options.log(
        `a request without the right key from ${caller}` +
          (record.failures >= FREE_FAILURES ? ` (${record.failures} in a row: made to wait)` : '')
      )
    }
  }
}

/** The client name from `initialize`, cleaned: control characters cannot forge a log line. */
function clientNameOf(params: unknown): string {
  const message = (params ?? {}) as { clientInfo?: { name?: unknown } }
  const name = message.clientInfo?.name
  const client = typeof name === 'string' ? name.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 40) : ''
  return client === '' ? 'An agent' : client
}

/** The request body as text, or null past MAX_BODY. */
async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function rpcError(res: ServerResponse, status: number, code: number, message: string, id: string | number = 0): void {
  sendJson(res, status, { jsonrpc: '2.0', id, error: { code, message } })
}
