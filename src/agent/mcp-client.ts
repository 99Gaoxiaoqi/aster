/**
 * One child process per MCP server, newline-delimited JSON-RPC on stdin/stdout.
 *
 * What this file is careful about, and why:
 *
 *   The handshake is mandatory and ordered. A server that has not answered `initialize` does not have
 *   tools, and calling `tools/list` early gets either nothing or a protocol error that reads like the
 *   server is broken. One request is in flight per server at a time here - MCP allows concurrency, but
 *   the only thing this client does concurrently is one model turn.
 *
 *   A dead server is forgotten, not retried forever. If the process exits, its tools are removed and
 *   the reason is kept, because a tool the model can still see but that cannot run is worse than no
 *   tool: the model will pick it and the user will read a failure that sounds like the task's fault.
 *
 *   stderr is collected, never ignored. It is where servers put the reason they are refusing to work,
 *   and a client that discards it reports "handshake failed" for a missing API key.
 *
 *   Every request has a deadline. A server that hangs is indistinguishable from one that is slow, and
 *   the model's turn cannot wait for whichever one it is.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

import {
  DEFAULT_TIMEOUT_MS,
  decodeMessages,
  decodeSse,
  safeJson,
  encodeMessage,
  errorFrom,
  resultText,
  toToolFunction,
  type McpServerConfig,
  type McpToolSpec
} from './mcp'
import { agentFetch } from './net'

export type McpStatus = 'starting' | 'ready' | 'failed' | 'stopped'

export interface McpServerState {
  readonly name: string
  readonly status: McpStatus
  readonly tools: readonly { readonly name: string; readonly description: string }[]
  /** Why it is not ready, in the server's own words where there are any. */
  readonly reason?: string
}

interface Pending {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: NodeJS.Timeout
}

interface Connection {
  config: McpServerConfig
  child: ChildProcessWithoutNullStreams | null
  status: McpStatus
  tools: McpToolSpec[]
  reason: string | undefined
  buffer: string
  stderr: string
  /** Handed out by a streamable http server at initialize; echoed on every later request. */
  sessionId: string | undefined
  nextId: number
  pending: Map<number, Pending>
  /** Serializes requests so one slow call cannot interleave with the handshake. */
  queue: Promise<unknown>
}

const MAX_STDERR = 2000
const PROTOCOL_VERSION = '2024-11-05'

/**
 * What a failed `fetch` actually says, in words a person can act on.
 *
 * Under dynamic name resolution `fetch` rejects with an `AggregateError` whose `message` is the word
 * "AggregateError" and nothing else: the codes live on `error.errors[]` (one per address tried) or, for a
 * single address, on `error.cause.code` and `.syscall`. Reading only `.message` turned a refused
 * connection into `not ready: AggregateError` - a reason that names no reason, which is the shape this
 * whole batch of work is about.
 *
 * Only `code` and `syscall` are read as facts; `.syscall` has been observed on the single-address form and
 * is optional everywhere. Anything else falls back to the message, then to the constructor name.
 */
export const describeTransportError = (error: unknown): string => {
  const lines: string[] = []
  const seen = new Set<unknown>()
  const collect = (value: unknown, depth: number): void => {
    if (value === null || typeof value !== 'object' || depth > 4 || seen.has(value)) return
    seen.add(value)
    const record = value as { code?: unknown; syscall?: unknown; errors?: unknown; cause?: unknown }
    const code = typeof record.code === 'string' ? record.code : ''
    const syscall = typeof record.syscall === 'string' ? record.syscall : ''
    if (code !== '' || syscall !== '') {
      const line = [code, syscall].filter((part) => part !== '').join(' ')
      if (!lines.includes(line)) lines.push(line)
    }
    if (Array.isArray(record.errors)) for (const child of record.errors) collect(child, depth + 1)
    collect(record.cause, depth + 1)
  }
  collect(error, 0)
  if (lines.length > 0) {
    // "lines" counts distinct code+syscall pairs, not addresses: two different hosts refused with the same
    // code and no syscall collapse into one line. Saying "共 N 个地址" would tell a bug report reader that N
    // addresses were tried, which this function never counted.
    // Sorted, not traversal order: two addresses refused with different codes arrive in whatever order the
    // resolver answered, and the sentence a person reads should not change between two runs of the same thing.
    const sorted = [...lines].sort()
    const suffix = sorted.length > 1 ? `（共 ${sorted.length} 条不同原因）` : ''
    return `连接失败：${sorted.join(' / ')}${suffix}`
  }
  // No code anywhere. undici puts a contentless wrapper on top of a transport failure, so the sentence a
  // person can act on is deeper in the chain; the walk below takes it by depth, not by matching the wrapper's
  // words. Only when nothing in the chain says anything does this fall back to naming that fact.
  const message = deepestSaid(error)
  return message === '' ? '连接失败：没有原因' : `连接失败：${message}`
}

/**
 * The sentence a person can act on, taken from the deepest layer that says anything.
 *
 * undici wraps a failed `fetch` in a `TypeError('fetch failed')` whose only content is the cause, so the
 * outer message names nothing. Depth is structure: it is measured, not matched. This deliberately contains
 * no copy of undici's wrapper text - a rule that lists the wrapper's words goes quiet the day undici renames
 * it, and the bug it was written for comes back with the tests still green.
 *
 * It holds because that outer error is a bare wrapper (measured 2026-12-08, builtin undici 6.27.0). If that
 * ever changes - an outer message that says something real, e.g. "unsupported protocol" - this rule keeps
 * working but prefers the shallower text; the condition is recorded here so the next reader can judge it
 * instead of guessing why "deepest" was chosen.
 *
 * Every sibling at that depth is kept, because picking one makes the sentence depend on `errors[]` order:
 * two addresses refused with different messages would print whichever was answered first.
 */
const messageLayers = (value: unknown, depth: number, into: Map<number, string[]>): void => {
  if (value === null || typeof value !== 'object' || depth > 4) return
  const record = value as { message?: unknown; cause?: unknown; errors?: unknown }
  // Only a layer that says something is recorded. An empty message is still a *level*: children are always
  // walked at `depth + 1` whether or not their parent had text, so an `AggregateError(…, '')` cannot lift its
  // children up into the wrapper's place. (Noel read this comment against the code and was right that the
  // first version said the empty level was recorded; it never was, and the behaviour does not need it to be.)
  const text = typeof record.message === 'string' ? record.message.trim() : ''
  if (text !== '') {
    const list = into.get(depth) ?? []
    list.push(text)
    into.set(depth, list)
  }
  if (Array.isArray(record.errors)) for (const child of record.errors) messageLayers(child, depth + 1, into)
  messageLayers(record.cause, depth + 1, into)
}

const deepestSaid = (value: unknown): string => {
  const layers = new Map<number, string[]>()
  messageLayers(value, 0, layers)
  const depths = [...layers.keys()].sort((a, b) => b - a)
  const deepest = depths[0]
  if (deepest === undefined) return ''
  // Sorted and deduped like the code path above: the same failure has to read the same way twice.
  return [...new Set(layers.get(deepest) ?? [])].sort().join(' / ')
}

export class McpHost {
  private readonly connections = new Map<string, Connection>()

  /** The tools, in the model's shape, for every server that is ready. */
  toolFunctions(): Array<{ name: string; description: string; parameters: unknown }> {
    const functions: Array<{ name: string; description: string; parameters: unknown }> = []
    for (const connection of this.connections.values()) {
      if (connection.status !== 'ready') continue
      for (const tool of connection.tools) functions.push(toToolFunction(connection.config.name, tool))
    }
    return functions
  }

  states(): McpServerState[] {
    return [...this.connections.values()].map((connection) => ({
      name: connection.config.name,
      status: connection.status,
      tools: connection.tools.map((tool) => ({ name: tool.name, description: tool.description ?? '' })),
      ...(connection.reason === undefined ? {} : { reason: connection.reason })
    }))
  }

  /**
   * Start the configured servers, and stop any that are no longer configured.
   *
   * Named `sync` rather than `start` because it is run again when the config changes, and a client
   * that only ever starts is a client that leaves the previous servers running.
   */
  async sync(configs: readonly McpServerConfig[]): Promise<McpServerState[]> {
    const wanted = new Set(configs.map((config) => config.name))

    for (const name of [...this.connections.keys()]) {
      if (wanted.has(name)) continue
      this.stop(name)
      this.connections.delete(name)
    }

    for (const config of configs) {
      const existing = this.connections.get(config.name)
      if (existing !== undefined) {
        // Same name and same command: keep the running process rather than restarting it on every
        // configure, which would drop a server's in-memory state mid-conversation.
        if (existing.config.command === config.command && existing.config.args.join('\0') === config.args.join('\0')) {
          continue
        }
        this.stop(config.name)
        this.connections.delete(config.name)
      }
      const connection: Connection = {
        config,
        child: null,
        status: 'starting',
        tools: [],
        reason: undefined,
        buffer: '',
        stderr: '',
        sessionId: undefined,
        nextId: 1,
        pending: new Map(),
        queue: Promise.resolve()
      }
      this.connections.set(config.name, connection)
    }

    await Promise.all(
      [...this.connections.values()]
        .filter((connection) => connection.child === null && connection.status === 'starting')
        .map((connection) => this.start(connection))
    )

    return this.states()
  }

  private async start(connection: Connection): Promise<void> {
    const { config } = connection
    try {
      if (config.transport === 'http') {
        await this.startHttp(connection)
        return
      }
      const child = spawn(config.command, [...config.args], {
        stdio: 'pipe',
        windowsHide: true,
        env: { ...process.env, ...(config.env ?? {}) }
      }) as ChildProcessWithoutNullStreams

      connection.child = child

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => this.onData(connection, chunk))

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        connection.stderr = (connection.stderr + chunk).slice(-MAX_STDERR)
      })

      child.on('error', (error) => this.fail(connection, `启动失败：${error.message}`))
      child.on('exit', (code, signal) => {
        // Only a surprise exit is a failure; a stop() we asked for is not.
        if (connection.status === 'stopped') return
        this.fail(connection, `进程退出（${signal ?? code}）${connection.stderr.trim() === '' ? '' : `：${connection.stderr.trim().slice(-300)}`}`)
      })

      const init = await this.request(connection, 'initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'aster', version: '1' }
      })
      if (init === null) throw new Error(connection.reason ?? 'handshake failed')

      // A notification, not a request: it has no id and takes no reply.
      child.stdin.write(encodeMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }))

      const listed = (await this.request(connection, 'tools/list', {})) as { tools?: unknown } | null
      const tools = Array.isArray(listed?.tools)
        ? (listed.tools as unknown[])
            .map((entry): McpToolSpec | null => {
              if (entry === null || typeof entry !== 'object') return null
              const typed = entry as { name?: unknown; description?: unknown; inputSchema?: unknown }
              if (typeof typed.name !== 'string' || typed.name.trim() === '') return null
              return {
                name: typed.name.trim(),
                ...(typeof typed.description === 'string' ? { description: typed.description } : {}),
                ...(typed.inputSchema === undefined ? {} : { inputSchema: typed.inputSchema })
              }
            })
            .filter((entry): entry is McpToolSpec => entry !== null)
        : []

      connection.tools = tools
      connection.status = 'ready'
      connection.reason = undefined
    } catch (error) {
      this.fail(connection, (error as Error).message)
    }
  }

  /**
   * A remote server: POST one JSON-RPC message, read one answer.
   *
   * `Mcp-Session-Id` is echoed back when the server hands one out at initialize - it is the only
   * thing that makes a stateless POST into a conversation, and a client that drops it gets a fresh
   * server on every call, which looks like tools that forget what they were asked.
   */
  private async startHttp(connection: Connection): Promise<void> {
    const initialize = await this.postHttp(connection, {
      jsonrpc: '2.0',
      id: connection.nextId++,
      method: 'initialize',
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'aster', version: '1' } }
    })
    if (initialize === null) throw new Error(connection.reason ?? 'handshake failed')

    await this.postHttp(connection, { jsonrpc: '2.0', method: 'notifications/initialized' })

    const listed = (await this.postHttp(connection, {
      jsonrpc: '2.0',
      id: connection.nextId++,
      method: 'tools/list',
      params: {}
    })) as { tools?: unknown } | null

    connection.tools = Array.isArray(listed?.tools)
      ? (listed.tools as unknown[])
          .map((entry): McpToolSpec | null => {
            if (entry === null || typeof entry !== 'object') return null
            const typed = entry as { name?: unknown; description?: unknown; inputSchema?: unknown }
            if (typeof typed.name !== 'string' || typed.name.trim() === '') return null
            return {
              name: typed.name.trim(),
              ...(typeof typed.description === 'string' ? { description: typed.description } : {}),
              ...(typed.inputSchema === undefined ? {} : { inputSchema: typed.inputSchema })
            }
          })
          .filter((entry): entry is McpToolSpec => entry !== null)
      : []

    connection.status = 'ready'
    connection.reason = undefined
  }

  /**
   * One POST. Returns the message whose id matches, or null for a notification.
   *
   * The timeout is on the whole exchange, and the error text carries the status and the first part of
   * the body: a remote server that answers 401 with a sentence is a server whose sentence is the
   * whole diagnosis.
   */
  private async postHttp(connection: Connection, message: Record<string, unknown>): Promise<unknown> {
    const { config } = connection
    if (config.url === undefined) throw new Error('这个服务没有 url')
    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const response = await agentFetch(config.url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          // Both, in this order: a streamable server may answer either way, and asking for only one
          // makes the other a protocol error rather than a preference.
          accept: 'application/json, text/event-stream',
          ...(connection.sessionId === undefined ? {} : { 'mcp-session-id': connection.sessionId })
        },
        body: JSON.stringify(message)
      })

      const session = response.headers.get('mcp-session-id')
      if (session !== null) connection.sessionId = session

      const body = await response.text()
      if (!response.ok) {
        connection.reason = `HTTP ${response.status}：${body.slice(0, 200)}`
        throw new Error(connection.reason)
      }
      if (message.id === undefined) return null

      const contentType = response.headers.get('content-type') ?? ''
      const parsed = contentType.includes('text/event-stream') ? decodeSse(body).messages : [safeJson(body)]
      for (const candidate of parsed) {
        if (candidate === null || typeof candidate !== 'object') continue
        if ((candidate as { id?: unknown }).id !== message.id) continue
        const error = errorFrom(candidate)
        if (error !== null) throw new Error(error)
        return (candidate as { result?: unknown }).result
      }
      // The answer to this id was not in the body: an event stream that closed early, or a server
      // that answered a different request. Both are failures that must not look like success.
      throw new Error('响应里没有这次请求的回复')
    } catch (error) {
      if ((error as Error).name === 'AbortError') throw new Error(`请求超时（${timeoutMs}ms）`)
      // A transport failure keeps the code and syscall: "fetch failed" is not a diagnosis.
      if ((error as { cause?: unknown }).cause !== undefined || (error as { errors?: unknown }).errors !== undefined) {
        throw new Error(describeTransportError(error))
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  private onData(connection: Connection, chunk: string): void {
    connection.buffer += chunk
    const { messages, rest, problems } = decodeMessages(connection.buffer)
    connection.buffer = rest
    if (problems.length > 0) {
      // stdout is the protocol channel; anything else on it belongs in the reason, not in the void.
      connection.stderr = (connection.stderr + `\n${problems.join('\n')}`).slice(-MAX_STDERR)
    }
    for (const message of messages) {
      if (message === null || typeof message !== 'object') continue
      const id = (message as { id?: unknown }).id
      if (typeof id !== 'number') continue // A notification from the server; nothing waits on it.
      const pending = connection.pending.get(id)
      if (pending === undefined) continue
      connection.pending.delete(id)
      clearTimeout(pending.timer)
      const error = errorFrom(message)
      if (error !== null) pending.reject(new Error(error))
      else pending.resolve((message as { result?: unknown }).result)
    }
  }

  /** One request, with the deadline the config asked for. Serialized per server. */
  private request(connection: Connection, method: string, params: unknown): Promise<unknown> {
    if (connection.config.transport === 'http') {
      const id = connection.nextId
      connection.nextId += 1
      const queued = connection.queue.then(
        () => this.postHttp(connection, { jsonrpc: '2.0', id, method, params }),
        () => this.postHttp(connection, { jsonrpc: '2.0', id, method, params })
      )
      connection.queue = queued.catch(() => undefined)
      return queued
    }

    const run = (): Promise<unknown> => {
      const child = connection.child
      if (child === null || child.stdin.destroyed) return Promise.reject(new Error('进程没有在运行'))

      const id = connection.nextId
      connection.nextId += 1
      const timeoutMs = connection.config.timeoutMs ?? DEFAULT_TIMEOUT_MS

      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          connection.pending.delete(id)
          reject(new Error(`${method} 超时（${timeoutMs}ms）`))
        }, timeoutMs)
        connection.pending.set(id, { resolve, reject, timer })
        child.stdin.write(encodeMessage({ jsonrpc: '2.0', id, method, params }))
      })
    }

    const queued = connection.queue.then(run, run)
    // The chain must not reject, or one failure would poison every later request.
    connection.queue = queued.catch(() => undefined)
    return queued
  }

  private fail(connection: Connection, reason: string): void {
    connection.status = 'failed'
    connection.tools = []
    connection.reason = reason.slice(0, 500)
    for (const [, pending] of connection.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error(reason))
    }
    connection.pending.clear()
    this.kill(connection)
  }

  private kill(connection: Connection): void {
    const child = connection.child
    connection.child = null
    if (child !== null && !child.killed) {
      child.stdin.end()
      child.kill()
    }
  }

  stop(name: string): void {
    const connection = this.connections.get(name)
    if (connection === undefined) return
    connection.status = 'stopped'
    this.kill(connection)
    for (const [, pending] of connection.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('服务已停止'))
    }
    connection.pending.clear()
  }

  stopAll(): void {
    for (const name of [...this.connections.keys()]) this.stop(name)
    this.connections.clear()
  }

  /** Call a tool by its model-facing name. Returns text, because that is what the model reads. */
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const target = this.resolve(name)
    if (target === null) throw new Error(`没有这个工具：${name}`)
    const { connection, tool } = target
    if (connection.status !== 'ready') {
      throw new Error(`${connection.config.name} 没有就绪：${connection.reason ?? connection.status}`)
    }
    const result = await this.request(connection, 'tools/call', { name: tool, arguments: args })
    return resultText(result)
  }

  /** The tool that a name refers to, across all ready servers. */
  private resolve(name: string): { connection: Connection; tool: string } | null {
    for (const connection of this.connections.values()) {
      if (connection.status !== 'ready') continue
      const match = connection.tools.find((tool) => toToolFunction(connection.config.name, tool).name === name)
      if (match !== undefined) return { connection, tool: match.name }
    }
    return null
  }
}
