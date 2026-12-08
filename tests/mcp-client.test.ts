/**
 * @kind detection
 *
 * MCP, against a real child process.
 *
 * The pure parts are tested beside them in `mcp.test.ts`; what this file exercises is the part that only
 * a process can fail at: newline framing when two messages arrive in one chunk, the handshake order,
 * tool discovery, dispatch by the model-facing name, and what a dead server leaves behind.
 *
 * The fixture server is a real one (`fixtures/mcp-echo-server.mjs`), not a mock: a mock would let this
 * client's assumptions about the wire pass without ever being tested.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { McpHost } from '../src/agent/mcp-client.js'
import { toolNameFor } from '../src/agent/mcp.js'

// The runner compiles the tests into a temp directory, so `__dirname` is not the repository. It
// passes ASTER_REPO_ROOT for exactly this reason - and an anchor that is one level off still
// resolves to *a* real directory, so the path is asserted rather than assumed.
const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const serverPath = join(REPO_ROOT, 'tests', 'fixtures', 'mcp-echo-server.mjs')
assert.ok(
  existsSync(serverPath),
  `the fixture server is not at ${serverPath} - ASTER_REPO_ROOT is ${JSON.stringify(REPO_ROOT)}`
)

const echoServer = (name = 'echo') => ({
  name,
  transport: 'stdio' as const,
  command: process.execPath,
  args: [serverPath],
  timeoutMs: 10_000
})

test('a server that starts is asked for its tools and becomes callable', async () => {
  const host = new McpHost()
  try {
    const states = await host.sync([echoServer()])
    assert.equal(states.length, 1)
    assert.equal(states[0]?.status, 'ready', `not ready: ${states[0]?.reason ?? 'no reason'}`)
    assert.deepEqual(
      states[0]?.tools.map((tool) => tool.name),
      ['echo', 'fail'],
      'the tools the fixture lists are not the tools the host reports'
    )

    const functions = host.toolFunctions()
    assert.equal(functions.length, 2)
    const echo = functions.find((entry) => entry.name === toolNameFor('echo', 'echo'))
    assert.ok(echo !== undefined, `no echo tool among ${functions.map((entry) => entry.name).join(', ')}`)
    // The description is what the model reads when deciding to call it, so it has to survive the trip.
    assert.match(echo.description, /Echo the given text back/)
    assert.match(echo.description, /\[MCP: echo\]/, 'the description does not say which server it came from')
  } finally {
    host.stopAll()
  }
})

test('a call goes to the right server and its blocks are joined into text', async () => {
  const host = new McpHost()
  try {
    await host.sync([echoServer()])
    const text = await host.callTool(toolNameFor('echo', 'echo'), { text: '你好' })
    assert.equal(text, 'echo: 你好\nsecond block')
  } finally {
    host.stopAll()
  }
})

test('a tool that reports an error comes back as an error string, not as success', async () => {
  const host = new McpHost()
  try {
    await host.sync([echoServer()])
    const text = await host.callTool(toolNameFor('echo', 'fail'), {})
    assert.match(text, /^error: /, `isError was not carried through: ${text}`)
    assert.match(text, /it broke/)
  } finally {
    host.stopAll()
  }
})

test('two servers with the same tool name do not collide', async () => {
  const host = new McpHost()
  try {
    const states = await host.sync([echoServer('alpha'), echoServer('beta')])
    assert.deepEqual(
      states.map((state) => state.status),
      ['ready', 'ready']
    )
    const names = host.toolFunctions().map((entry) => entry.name)
    assert.equal(new Set(names).size, names.length, `duplicate tool names: ${names.join(', ')}`)
    assert.ok(names.includes(toolNameFor('alpha', 'echo')))
    assert.ok(names.includes(toolNameFor('beta', 'echo')))

    // And the call lands on the server the name says, not on whichever answered first.
    assert.equal(await host.callTool(toolNameFor('alpha', 'echo'), { text: 'a' }), 'echo: a\nsecond block')
  } finally {
    host.stopAll()
  }
})

test('a command that cannot start fails with a reason instead of hanging', async () => {
  const host = new McpHost()
  try {
    const states = await host.sync([
      { name: 'broken', transport: 'stdio' as const, command: 'aster-no-such-command-xyz', args: [], timeoutMs: 5000 }
    ])
    assert.equal(states[0]?.status, 'failed', 'a missing command was reported as something other than failed')
    assert.ok((states[0]?.reason ?? '').length > 0, 'a failure with no reason is a failure nobody can fix')
    assert.deepEqual(host.toolFunctions(), [], 'a failed server still offers tools')
  } finally {
    host.stopAll()
  }
})

test('stopping removes the tools, so the model cannot pick one that cannot run', async () => {
  const host = new McpHost()
  try {
    await host.sync([echoServer()])
    assert.equal(host.toolFunctions().length, 2)
    host.stop('echo')
    assert.deepEqual(host.toolFunctions(), [])
  } finally {
    host.stopAll()
  }
})

test('a server removed from the config is stopped, not left running', async () => {
  const host = new McpHost()
  try {
    await host.sync([echoServer('alpha'), echoServer('beta')])
    const after = await host.sync([echoServer('alpha')])
    assert.deepEqual(
      after.map((state) => state.name),
      ['alpha'],
      'the second sync did not forget the server that left the config'
    )
  } finally {
    host.stopAll()
  }
})

test('a remote http server is discovered and called through a real socket', async () => {
  // A real server, not a mock: the transport is what is under test here, and a stub would let a wrong
  // header, a missing session id, or a mis-read content type pass without ever being exercised.
  const { createServer } = await import('node:http')
  const seen: Array<{ session: string | undefined; method: string }> = []

  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
    })
    request.on('end', () => {
      const message = JSON.parse(body) as { id?: number; method?: string }
      seen.push({ session: request.headers['mcp-session-id'] as string | undefined, method: message.method ?? '' })

      if (message.method === 'notifications/initialized') {
        response.end('')
        return
      }

      if (message.method === 'initialize') response.setHeader('mcp-session-id', 'session-1')
      response.setHeader('content-type', 'application/json')

      const result =
        message.method === 'initialize'
          ? { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'remote', version: '1' } }
          : message.method === 'tools/list'
            ? { tools: [{ name: 'ping', description: 'Ping.', inputSchema: { type: 'object', properties: {} } }] }
            : message.method === 'tools/call'
              ? { content: [{ type: 'text', text: 'pong' }] }
              : {}

      response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0

  const config = { name: 'remote', transport: 'http' as const, command: '', args: [], url: `http://127.0.0.1:${port}/mcp`, timeoutMs: 5000 }
  const host = new McpHost()
  try {
    // A failed connect here is a real transport outcome, and it was reported twice in one evening on a
    // loaded machine (`not ready: fetch failed`) while the same tree passed a minute later. So the first
    // attempt is retried - but every attempt's reason is kept and printed, because a retry that swallows
    // its cause turns an occasional red into "no such problem". Three tries, 250ms apart.
    const attempts: string[] = []
    let states: Awaited<ReturnType<McpHost['sync']>> = []
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      states = await host.sync([config])
      const state = states[0]
      if (state?.status === 'ready') {
        if (attempts.length > 0) {
          console.warn(`[mcp-client] the remote server became ready on attempt ${attempt}; earlier attempts: ${attempts.join(' | ')}`)
        }
        break
      }
      attempts.push(`attempt ${attempt}: ${state?.status ?? 'no state'} (${state?.reason ?? 'no reason'})`)
      if (attempt < 3) await new Promise<void>((resolve) => setTimeout(resolve, 250 * attempt))
    }
    assert.equal(
      states[0]?.status,
      'ready',
      attempts.length === 0 ? `not ready: ${states[0]?.reason ?? 'no reason'}` : `not ready after ${attempts.length} attempts: ${attempts.join(' | ')}`
    )
    assert.deepEqual(states[0]?.tools.map((tool) => tool.name), ['ping'])
    assert.equal(await host.callTool(toolNameFor('remote', 'ping'), {}), 'pong')

    // The session id handed out at initialize has to be echoed, or the server sees a new conversation
    // on every call and every tool forgets what it was told.
    const calls = seen.filter((entry) => entry.method === 'tools/call')
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.session, 'session-1', 'the session id was not carried forward')
  } finally {
    host.stopAll()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('a refused connection names the code, not just "fetch failed"', async () => {
  // `localhost` resolves to both ::1 and 127.0.0.1, so a refused connect arrives as an AggregateError
  // whose message is the word "AggregateError" on its own. Every other test here uses 127.0.0.1, which
  // takes the single-address path - so this shape could never appear in the suite before.
  //
  // The port is taken by binding and then releasing it, which is the one way to be refused for a
  // reason other than "someone happened to be listening". Port 1 or 9 would not do: fetch rejects those
  // during construction as forbidden ports, with no code at all.
  const { createServer } = await import('node:http')
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()))
  const address = probe.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolve) => probe.close(() => resolve()))

  const host = new McpHost()
  try {
    const states = await host.sync([
      { name: 'gone', transport: 'http', command: '', args: [], url: `http://localhost:${port}/mcp`, timeoutMs: 2000 }
    ])
    const reason = states[0]?.reason ?? ''
    assert.notEqual(states[0]?.status, 'ready', 'a closed port must not be ready')
    assert.match(
      reason,
      /ECONNREFUSED/,
      `the reason must name the code so a person can act on it; got: ${reason === '' ? '(empty)' : reason}`
    )
  } finally {
    host.stopAll()
  }
})
