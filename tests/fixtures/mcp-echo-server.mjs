/**
 * A minimal MCP server over stdio, used by the tests.
 *
 * It speaks the same protocol a real server does - newline-delimited JSON-RPC, `initialize`, then
 * `notifications/initialized`, then `tools/list`, then `tools/call` - and it does one thing: echo the
 * text back. That is enough to prove the client's framing, handshake order, tool discovery and
 * dispatch all work against a process that is not this one.
 *
 * Deliberately not a mock: a mock would have let the client's assumptions about the wire (one message
 * per write, ids echoed as strings, no batching) pass without ever being tested.
 */
let buffer = ''

const send = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo the given text back.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Text to echo.' } },
      required: ['text'],
      additionalProperties: false
    }
  },
  {
    name: 'fail',
    description: 'Always fails, with a message a person can read.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  }
]

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let cut = buffer.indexOf('\n')
  while (cut >= 0) {
    const line = buffer.slice(0, cut).trim()
    buffer = buffer.slice(cut + 1)
    if (line !== '') handle(line)
    cut = buffer.indexOf('\n')
  }
})

const handle = (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    process.stderr.write(`not json: ${line}\n`)
    return
  }

  if (message.id === undefined) return // notification: `initialized`, nothing to answer

  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1' } }
    })
    return
  }

  if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: TOOLS } })
    return
  }

  if (message.method === 'tools/call') {
    const name = message.params?.name
    if (name === 'echo') {
      // Two blocks, so the client's joining is exercised rather than assumed.
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [
            { type: 'text', text: `echo: ${String(message.params?.arguments?.text ?? '')}` },
            { type: 'text', text: 'second block' }
          ]
        }
      })
      return
    }
    if (name === 'fail') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'it broke' }], isError: true } })
      return
    }
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `no such tool: ${name}` } })
    return
  }

  send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `no such method: ${message.method}` } })
}
