/**
 * The MCP server a coding-agent CLI spawns.
 *
 * It is deliberately tiny: newline-delimited JSON-RPC on stdio (the framing Aster's own MCP client
 * speaks), three methods, and a loopback HTTP call for everything real. The tools themselves - what
 * they do, what they may touch - live in the agent process (`tool-endpoint.ts`); this process only
 * translates a protocol. That split is what keeps a bridge failure from being a tools-policy change.
 *
 * Run as `electron <this file>` with `ELECTRON_RUN_AS_NODE=1`, or as `node <this file>` in a test.
 */
import { request as httpRequest } from 'node:http'

interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: unknown
}

interface ToolList {
  tools: Array<{ name: string; description?: string; inputSchema?: unknown }>
}

const args = new Map<string, string>()
for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index] ?? ''
  if (!argument.startsWith('--')) continue
  const name = argument.slice(2)
  const value = process.argv[index + 1] ?? ''
  if (value !== '' && !value.startsWith('--')) {
    args.set(name, value)
    index += 1
  } else {
    args.set(name, '')
  }
}

const base = args.get('url') ?? ''
const token = args.get('token') ?? ''

const send = (message: unknown): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

const answer = (id: JsonRpcRequest['id'], result: unknown): void =>
  send({ jsonrpc: '2.0', id: id ?? null, result })

const fail = (id: JsonRpcRequest['id'], code: number, message: string): void =>
  send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

const callEndpoint = async (path: string, body?: unknown): Promise<unknown> => {
  const url = new URL(`${base}${path}`)
  url.searchParams.set('token', token)
  const payload = body === undefined ? null : JSON.stringify(body)
  const { promise, resolve, reject } = Promise.withResolvers<unknown>()
  const outgoing = httpRequest(
    url,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'content-type': 'application/json' }
    },
    (incoming) => {
      const chunks: Buffer[] = []
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
      incoming.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch {
          reject(new Error('the tool endpoint answered something that is not JSON'))
        }
      })
    }
  )
  outgoing.on('error', reject)
  if (payload !== null) outgoing.write(payload)
  outgoing.end()
  return promise
}

const handle = async (message: JsonRpcRequest): Promise<void> => {
  const method = message.method ?? ''
  if (method === 'initialize') {
    const params =
      typeof message.params === 'object' && message.params !== null
        ? (message.params as Record<string, unknown>)
        : {}
    answer(message.id, {
      protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'aster', version: '1.0.0' }
    })
    return
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return
  if (method === 'ping') {
    answer(message.id, {})
    return
  }
  if (method === 'tools/list') {
    const list = (await callEndpoint('/tools')) as ToolList
    answer(message.id, { tools: list.tools })
    return
  }
  if (method === 'tools/call') {
    const params =
      typeof message.params === 'object' && message.params !== null
        ? (message.params as Record<string, unknown>)
        : {}
    const name = typeof params.name === 'string' ? params.name : ''
    const toolArgs =
      typeof params.arguments === 'object' && params.arguments !== null && !Array.isArray(params.arguments)
        ? params.arguments
        : {}
    answer(message.id, await callEndpoint('/call', { name, arguments: toolArgs }))
    return
  }
  fail(message.id, -32601, `unknown method: ${method}`)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk: string) => {
  buffer += chunk
  let newline = buffer.indexOf('\n')
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    newline = buffer.indexOf('\n')
    if (line === '') continue
    let message: JsonRpcRequest
    try {
      message = JSON.parse(line) as JsonRpcRequest
    } catch {
      fail(null, -32700, 'parse error')
      continue
    }
    void handle(message).catch((error: unknown) => {
      fail(message.id, -32603, error instanceof Error ? error.message : String(error))
    })
  }
})
process.stdin.on('end', () => process.exit(0))
