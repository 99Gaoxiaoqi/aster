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
  encodeMessage,
  errorFrom,
  resultText,
  toToolFunction,
  type McpServerConfig,
  type McpToolSpec
} from './mcp'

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
  nextId: number
  pending: Map<number, Pending>
  /** Serializes requests so one slow call cannot interleave with the handshake. */
  queue: Promise<unknown>
}

const MAX_STDERR = 2000
const PROTOCOL_VERSION = '2024-11-05'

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

    for (const [name, connection] of [...this.connections]) {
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
