/**
 * A local MCP client, over a real socket, for the remote-access tests.
 *
 * The production client (`src/agent/mcp-client.ts`) speaks the same protocol but has no way to send
 * an Authorization header, and the header is the boundary under test. Keeping this small client in
 * the test tree means the tests assert against the wire - status codes, JSON-RPC ids, the
 * `mcp-session-id` header - rather than against the server's own helper functions.
 */
export interface RemoteReply {
  id?: unknown
  result?: unknown
  error?: { code: number; message: string }
}

const isReply = (value: unknown): value is RemoteReply => value !== null && typeof value === 'object'

export class RemoteMcpClient {
  private session: string | null = null
  private nextId = 1
  private token: string

  constructor(
    private readonly url: string,
    token: string,
    private readonly clientName = 'claude-code'
  ) {
    this.token = token
  }

  get sessionId(): string | null {
    return this.session
  }

  setToken(token: string): void {
    this.token = token
  }

  post(body: unknown, extra: Record<string, string> = {}): Promise<Response> {
    return fetch(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(this.session === null ? {} : { 'mcp-session-id': this.session }),
        ...extra
      },
      body: JSON.stringify(body)
    })
  }

  async initialize(): Promise<{ status: number; reply: RemoteReply }> {
    const response = await this.post({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: this.clientName, version: '1' }
      }
    })
    const session = response.headers.get('mcp-session-id')
    if (session !== null) this.session = session
    return { status: response.status, reply: await replyOf(response) }
  }

  async initialized(): Promise<number> {
    return (await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status
  }

  async request(method: string, params: unknown = {}): Promise<{ status: number; reply: RemoteReply }> {
    const response = await this.post({ jsonrpc: '2.0', id: this.nextId++, method, params })
    return { status: response.status, reply: await replyOf(response) }
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<{ status: number; reply: RemoteReply }> {
    return this.request('tools/call', { name, arguments: args })
  }
}

const replyOf = async (response: Response): Promise<RemoteReply> => {
  const parsed: unknown = await response.json()
  return isReply(parsed) ? parsed : {}
}

/** The text of a tool result, as the protocol's content blocks carry it. */
export const replyText = (reply: RemoteReply): string => {
  const result = reply.result
  if (result === null || typeof result !== 'object' || !('content' in result)) return ''
  const content = result.content
  if (!Array.isArray(content)) return ''
  return content.map((block) => (block !== null && typeof block === 'object' && 'text' in block ? String(block.text) : '')).join('\n')
}

export const replyIsError = (reply: RemoteReply): boolean => {
  const result = reply.result
  return result !== null && typeof result === 'object' && 'isError' in result && result.isError === true
}
