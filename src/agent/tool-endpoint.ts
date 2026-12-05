/**
 * Aster's browser tools, reachable from a child process.
 *
 * A coding-agent CLI (Claude Code, Codex) runs its own tool loop; the only honest way to give it
 * Aster's tabs is to hand it a tool server rather than try to sit inside its loop. That server is
 * this endpoint: a loopback-only HTTP surface, one unguessable token per process, serving the same
 * tool list and the same executor the conversation uses. The CLI's MCP config points a small stdio
 * bridge (`mcp-bridge.ts`) at it.
 *
 * Loopback plus token, not a Unix socket: Electron's utility process and a spawned CLI child share a
 * network namespace on every platform Aster ships, while a socket path does not survive Windows.
 */
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'

export interface ToolEndpointTool {
  name: string
  description: string
  parameters: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
    additionalProperties: false
  }
}

export interface ToolEndpointHost {
  tools: readonly ToolEndpointTool[]
  /**
   * The tools the turn currently running may call. The endpoint is the authority: Claude's
   * `--allowedTools` only hides tools from its own menu, while this list decides what `/call`
   * executes. Empty means no tool at all, which is what a job with `tools: []` gets.
   */
  allowedTools(): readonly string[]
  setAllowedTools(names: readonly string[]): void
  call(name: string, args: Record<string, unknown>): Promise<unknown>
}

export interface ToolEndpoint {
  url: string
  token: string
  close(): Promise<void>
}

/** A tool result as MCP carries it: text, with `isError` when the tool refused or failed. */
export const toolResult = (value: unknown): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } => {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  return { content: [{ type: 'text', text }] }
}

const MAX_BODY_BYTES = 1_000_000

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buffer.byteLength
    if (size > MAX_BODY_BYTES) throw new Error('tool request is too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export const startToolEndpoint = async (host: ToolEndpointHost): Promise<ToolEndpoint> => {
  const token = randomBytes(24).toString('hex')
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const reply = (status: number, body: unknown): void => {
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify(body))
      }
      if (url.searchParams.get('token') !== token) {
        reply(401, { error: 'unauthorized' })
        return
      }
      if (request.method === 'GET' && url.pathname === '/tools') {
        const allowed = new Set(host.allowedTools())
        reply(200, {
          tools: host.tools
            .filter((tool) => allowed.has(tool.name))
            .map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.parameters
            }))
        })
        return
      }
      if (request.method === 'POST' && url.pathname === '/call') {
        try {
          const parsed: unknown = JSON.parse(await readBody(request))
          const record = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
          const name = typeof record.name === 'string' ? record.name : ''
          const args =
            typeof record.arguments === 'object' && record.arguments !== null && !Array.isArray(record.arguments)
              ? (record.arguments as Record<string, unknown>)
              : {}
          if (name === '') {
            reply(400, { error: 'a tool name is required' })
            return
          }
          if (!host.allowedTools().includes(name)) {
            reply(200, {
              content: [{ type: 'text', text: `The tool "${name}" is not enabled for this turn.` }],
              isError: true
            })
            return
          }
          reply(200, toolResult(await host.call(name, args)))
        } catch (error) {
          reply(200, {
            content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
            isError: true
          })
        }
        return
      }
      reply(404, { error: 'not found' })
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  const bound = Promise.withResolvers<number>()
  server.once('error', bound.reject)
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    if (address === null || typeof address === 'string') bound.reject(new Error('the tool endpoint did not bind'))
    else bound.resolve(address.port)
  })
  const port = await bound.promise
  return {
    url: `http://127.0.0.1:${port}`,
    token,
    close: () => {
      const closed = Promise.withResolvers<void>()
      server.close(() => closed.resolve())
      return closed.promise
    }
  }
}
