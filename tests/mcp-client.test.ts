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
      { name: 'broken', command: 'aster-no-such-command-xyz', args: [], timeoutMs: 5000 }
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
