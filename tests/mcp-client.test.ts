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

import { describeTransportError, McpHost } from '../src/agent/mcp-client.js'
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

test('a refused connection names the code, not just "fetch failed"', async (t) => {
  // `localhost` usually resolves to both ::1 and 127.0.0.1, and a refused connect over two addresses arrives
  // as an AggregateError whose message is the word "AggregateError" on its own. Every other test here uses
  // 127.0.0.1, which takes the single-address path - so this shape could never appear in the suite before.
  //
  // Whether that branch is reached is a property of THIS machine's name resolution, not of the code, so the
  // test measures it instead of assuming it in a comment: on an IPv4-only host the aggregate branch cannot
  // be reached at all, and silently passing there would be a green that no longer tests what it claims.
  // Skipping by name makes that visible; when both addresses are there, the reason must carry the
  // "how many addresses" fingerprint, which is the only thing that proves the aggregate path ran.
  //
  // The port is taken by binding and then releasing it, which is the one way to be refused for a reason
  // other than "someone happened to be listening". Port 1 or 9 would not do: fetch rejects those during
  // construction as forbidden ports, with no code at all.
  const { createServer } = await import('node:http')
  const { lookup } = await import('node:dns/promises')
  const addresses = await lookup('localhost', { all: true }).catch(() => [])
  if (addresses.length < 2) {
    t.skip(`localhost resolves to ${addresses.length} address here; the aggregate branch cannot be reached`)
    return
  }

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
    // The fingerprint that the aggregate branch ran. `McpServerReport` exposes only `reason: string`, so the
    // evidence has to be text - but it can still be text that binds to a term rather than to a sentence:
    // the errno name appears once per address that was refused, so two of them means two addresses reported.
    // The wording of the summary line belongs to the formatter, and its exact string is asserted in the unit
    // test above; if someone rewrites it, that unit test must change too, and this one keeps working.
    const refusals = (reason.match(/ECONNREFUSED/g) ?? []).length
    assert.ok(
      refusals >= 2,
      `expected the aggregate path (${addresses.length} addresses resolved here) to report more than one refusal; got ${refusals} in: ${reason}`
    )
  } finally {
    host.stopAll()
  }
})

test('a single-address refusal prints the code, and never the wrapper', async () => {
  // Pinned to 127.0.0.1 on purpose: `localhost` resolves to one or two addresses depending on the host, and
  // this test is about the shape that arrives when there is exactly one. The port is taken by binding and
  // releasing it, which is the only way to be refused for a reason other than "someone was listening".
  //
  // The assertion names the runtime, so a failure says which undici produced the text instead of making the
  // next reader re-derive it.
  const { createServer } = await import('node:http')
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()))
  const address = probe.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolve) => probe.close(() => resolve()))

  const host = new McpHost()
  try {
    const states = await host.sync([
      { name: 'gone', transport: 'http', command: '', args: [], url: `http://127.0.0.1:${port}/mcp`, timeoutMs: 2000 }
    ])
    const reason = states[0]?.reason ?? ''
    const where = `node ${process.version}`
    assert.notEqual(states[0]?.status, 'ready', `a closed port must not be ready (${where})`)
    assert.match(reason, /ECONNREFUSED/, `the reason must name the code (${where}); got: ${reason === '' ? '(empty)' : reason}`)
    // The point of the fifth commit: what the person reads is the cause's sentence, not the runtime's wrapper.
    assert.ok(
      !/fetch failed|AggregateError/.test(reason),
      `the wrapper must not reach the reader (${where}); got: ${reason}`
    )
  } finally {
    host.stopAll()
  }
})

/**
 * The formatter's own shape, without a machine underneath it.
 *
 * `localhost` reaching the aggregate branch is a property of the host's name resolution, so an end-to-end
 * test can only sometimes reach it. A hand-made error reaches it everywhere.
 *
 * The fixture is not invented: its two children are the ones a real refused connect produced on this
 * machine on 2026-12-08 (node 22.23.1, undici's fetch): one address with only a code, one with a code and
 * a syscall. What that observation cannot promise is that a future undici keeps producing this shape -
 * which is why the end-to-end test beside it stays, and why this one is checked against the exact string
 * the real run printed.
 */
test('an aggregate transport failure is described line by line, with a count of distinct reasons', () => {
  const aggregate = new AggregateError(
    [
      Object.assign(new Error('connect ECONNREFUSED ::1:50689'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:50689'), { code: 'ECONNREFUSED', syscall: 'connect' })
    ],
    'fetch failed'
  )
  assert.equal(describeTransportError(aggregate), '连接失败：ECONNREFUSED / ECONNREFUSED connect（共 2 条不同原因）')

  // Same reason twice is one line: the count is of distinct code+syscall pairs, not of addresses tried.
  const same = new AggregateError(
    [
      Object.assign(new Error('connect ECONNREFUSED ::1:50689'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:50689'), { code: 'ECONNREFUSED' })
    ],
    'fetch failed'
  )
  assert.equal(describeTransportError(same), '连接失败：ECONNREFUSED')

  // A single-address failure arrives as a plain TypeError with a cause.
  const single = Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:50689'), { code: 'ECONNREFUSED', syscall: 'connect' })
  })
  assert.equal(describeTransportError(single), '连接失败：ECONNREFUSED connect')

  // Nothing useful inside: the message is still better than a bare constructor name.
  assert.equal(describeTransportError(new Error('boom')), '连接失败：boom')
})

test('siblings at the deepest level are all kept, in an order nobody has to remember', () => {
  // Two different sentences under one AggregateError. Picking the first one makes the output depend on the
  // order the resolver answered in: measured on this machine, X,Y and Y,X printed different sentences.
  const x = new Error('bad port')
  const y = new Error('server said no')
  const forward = new TypeError('fetch failed', { cause: new AggregateError([x, y], '') })
  const backward = new TypeError('fetch failed', { cause: new AggregateError([y, x], '') })
  assert.equal(describeTransportError(forward), '连接失败：bad port / server said no')
  assert.equal(describeTransportError(backward), describeTransportError(forward))
})

test('the sentence does not depend on what the runtime calls its wrapper', () => {
  // The rule this replaced matched the wrapper's own words, so a renamed wrapper would have gone quiet and
  // the original bug would have come back with every test still green.
  const wrappers = ['fetch failed', 'fetch error', 'something else entirely']
  const said = wrappers.map((text) =>
    describeTransportError(new TypeError(text, { cause: new Error('bad port') }))
  )
  for (const one of said) assert.equal(one, '连接失败：bad port')
})

test('an empty aggregate level still counts as a level', () => {
  // `new AggregateError([…], '')` carries an empty message. Children are walked at `depth + 1` whether or not
  // their parent had text, so the child's sentence is still the deepest one and does not get confused with
  // the wrapper's own words. (This is a fact about the walk, not about the empty level being recorded - the
  // comment in `messageLayers` says which is which.)
  const wrapped = new TypeError('fetch failed', {
    cause: new AggregateError([new Error('bad port')], '')
  })
  assert.equal(describeTransportError(wrapped), '连接失败：bad port')

  // And when nothing anywhere says anything, the outer text is what a person reads - the case the walk has
  // no better answer for, pinned so a future "cleaner" fallback does not invent one.
  const silent = new TypeError('fetch failed', { cause: new AggregateError([new Error('')], '') })
  assert.equal(describeTransportError(silent), '连接失败：fetch failed')
})

test('a failure with no code still says something a person can act on', () => {
  // undici wraps every transport failure in `fetch failed`, so the outer message is noise; the sentence
  // worth printing is one level in. `bad port` is what a forbidden port produced in a real run on this
  // machine (node 22.23.1); the wrapped shape is reproduced here by hand because it needs no network.
  const wrapped = new TypeError('fetch failed', { cause: new Error('bad port') })
  assert.equal(describeTransportError(wrapped), '连接失败：bad port')

  // A cause with nothing in it: there is no deeper sentence to prefer, so the outer text is left exactly as
  // the runtime wrote it. This is the price of having no literal to recognise a wrapper by - and the reading
  // that would change the rule is an undici whose wrapper stops being contentless (see the walk's comment).
  assert.equal(describeTransportError(Object.assign(new TypeError('fetch failed'), { cause: {} })), '连接失败：fetch failed')

  // Nothing at all: same answer, not an empty reason.
  assert.equal(describeTransportError(new Error('')), '连接失败：没有原因')
})
