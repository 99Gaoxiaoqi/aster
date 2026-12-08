/**
 * @kind detection
 *
 * The MCP config and framing layer, without a process.
 *
 * `mcp.json` lives under app data: an installer, a sync client or a tired person can write it. Every
 * refusal here is a case where a spawn with a strange command would otherwise have happened, and the
 * reason comes back so the settings page can show it - an empty list with a typo in the file looks
 * exactly like an empty list with no servers configured.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_TIMEOUT_MS,
  MAX_SERVERS,
  decodeMessages,
  decodeSse,
  encodeMessage,
  errorFrom,
  resultText,
  safeJson,
  sanitizeMcpConfig,
  splitToolName,
  toToolFunction,
  toolNameFor
} from '../src/agent/mcp.js'

test('a normal config is read as written', () => {
  const config = sanitizeMcpConfig({
    mcpServers: [{ name: 'files', command: 'npx', args: ['-y', 'some-server'], env: { TOKEN: 'x' } }]
  })
  assert.deepEqual(config.problems, [])
  assert.equal(config.servers.length, 1)
  assert.deepEqual(config.servers[0], {
    name: 'files',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'some-server'],
    env: { TOKEN: 'x' },
    timeoutMs: DEFAULT_TIMEOUT_MS
  })
})

test('a url server is http, and the two forms cannot be mixed', () => {
  const config = sanitizeMcpConfig({
    mcpServers: [
      { name: 'remote', url: 'https://mcp.example.test/mcp' },
      { name: 'both', url: 'https://mcp.example.test/mcp', command: 'npx' },
      { name: 'file-url', url: 'file:///c:/servers/x.js' },
      { name: 'neither' }
    ]
  })
  assert.equal(config.servers.length, 1, JSON.stringify(config.problems))
  assert.deepEqual(config.servers[0], {
    name: 'remote',
    transport: 'http',
    command: '',
    args: [],
    url: 'https://mcp.example.test/mcp',
    timeoutMs: DEFAULT_TIMEOUT_MS
  })
  const reasons = config.problems.map((problem) => problem.reason).join(' | ')
  assert.match(reasons, /只能选一个/)
  // `file:` is not a server: fetch would fail in a way that reads like the server is down.
  assert.match(reasons, /不是 http\(s\)/)
  assert.match(reasons, /缺少 command/)
})

test('an sse body yields one message per data line, and framing is not a message', () => {
  const body = [
    'event: message',
    'data: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}',
    '',
    ': keep-alive comment',
    'data: [DONE]',
    'data: {not json'
  ].join('\n')
  const decoded = decodeSse(body)
  assert.equal(decoded.messages.length, 1)
  assert.deepEqual(decoded.messages[0], { jsonrpc: '2.0', id: 1, result: { tools: [] } })
  assert.equal(decoded.problems.length, 1, 'a malformed data line was not reported')
  assert.notEqual(safeJson('{"a":1}'), null)
  assert.equal(safeJson('nope'), null)
})

test('an absent or unrecognised file is no servers, not an error', () => {
  for (const raw of [null, undefined, {}, { mcpServers: [] }, { servers: [{ name: 'x', command: 'y' }] }]) {
    const config = sanitizeMcpConfig(raw)
    assert.deepEqual(config.servers, [], `read something from ${JSON.stringify(raw)}`)
    assert.deepEqual(config.problems, [], `complained about ${JSON.stringify(raw)}`)
  }
})

test('every refusal names the entry and the reason', () => {
  const config = sanitizeMcpConfig({
    mcpServers: [
      { command: 'npx' },
      { name: 'no-command' },
      { name: 'spaced', command: 'npx -y thing' },
      { name: 'ok', command: 'npx', args: [1, 'real'] },
      { name: 'ok', command: 'npx' },
      'not-an-object'
    ]
  })
  const reasons = config.problems.map((problem) => `${problem.index}:${problem.reason}`)
  assert.equal(config.problems.length, 5, `expected five refusals, got ${reasons.join(' | ')}`)
  assert.match(reasons[0] ?? '', /缺少 name/)
  assert.match(reasons[1] ?? '', /缺少 command/)
  // A command with a space is a command plus arguments in the wrong field: spawn does not use a shell.
  assert.match(reasons[2] ?? '', /空格/)
  assert.match(reasons[3] ?? '', /重复/)
  assert.match(reasons[4] ?? '', /不是一个对象/)
  assert.deepEqual(config.servers.map((server) => server.name), ['ok'])
  // Non-string arguments are dropped rather than stringified into ``1``.
  assert.deepEqual(config.servers[0]?.args, ['real'])
})

test('more servers than the limit is reported, not silently truncated', () => {
  const many = Array.from({ length: MAX_SERVERS + 2 }, (_, index) => ({ name: `s${index}`, command: 'cmd' }))
  const config = sanitizeMcpConfig({ mcpServers: many })
  assert.equal(config.servers.length, MAX_SERVERS)
  assert.equal(config.problems.length, 1)
  assert.match(config.problems[0]?.reason ?? '', new RegExp(String(MAX_SERVERS)))
})

test('a tool name round-trips through the prefix, including names with underscores', () => {
  const cases: Array<[string, string]> = [
    ['files', 'read_file'],
    ['my_server', 'list_things'],
    ['server one', 'tool.with.dots'],
    ['a__b', 'c__d']
  ]
  for (const [server, tool] of cases) {
    const name = toolNameFor(server, tool)
    assert.match(name, /^[A-Za-z0-9_-]{1,64}$/, `illegal function name: ${name}`)
    const split = splitToolName(name)
    assert.ok(split !== null, `could not split ${name}`)
    // The halves are cleaned, so they are compared cleaned.
    assert.match(split.server, /^[A-Za-z0-9_-]+$/)
    assert.match(split.tool, /^[A-Za-z0-9_-]+$/)
    assert.equal(toolNameFor(split.server, split.tool), name, `did not round-trip: ${name}`)
  }
})

test('a name that is not ours splits to null rather than guessing', () => {
  for (const name of ['read_tab', 'mcp', 'mcp__', 'mcp__only', 'mcp__a__', 'mcpx__a__b']) {
    assert.equal(splitToolName(name), null, `claimed: ${name}`)
  }
})

test('a listed tool becomes a model function, and a schema we do not understand does not vanish', () => {
  const fn = toToolFunction('files', {
    name: 'read_file',
    description: 'Read a file.\n\nReturns text.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } }
  })
  assert.equal(fn.name, toolNameFor('files', 'read_file'))
  assert.equal(fn.description.includes('\n'), false, 'the description kept its newlines, which the model reads as noise')
  assert.deepEqual(fn.parameters, { type: 'object', properties: { path: { type: 'string' } } })

  const noSchema = toToolFunction('files', { name: 'ping' })
  assert.deepEqual(noSchema.parameters, { type: 'object', properties: {}, additionalProperties: true })
  assert.match(noSchema.description, /no description/)
})

test('a schema the relay would reject is repaired, not sent', () => {
  // The relay's strict backend requires a top-level type of exactly 'object'. A missing type is the
  // common MCP case; an array type or a non-object `properties` is a broken schema. All three would
  // otherwise come back as the same 400 ("rejected by an internal MaaS component") on half the
  // requests, because the relay has one backend that validates and one that does not.
  const missingType = toToolFunction('files', {
    name: 'search',
    inputSchema: { properties: { q: { type: 'string' } }, required: ['q'] }
  })
  assert.deepEqual(missingType.parameters, {
    properties: { q: { type: 'string' } },
    required: ['q'],
    type: 'object'
  })

  const badType = toToolFunction('files', { name: 'x', inputSchema: { type: ['object', 'null'], properties: {} } })
  assert.deepEqual(badType.parameters, { type: 'object', properties: {}, additionalProperties: true })

  const badProperties = toToolFunction('files', { name: 'y', inputSchema: { type: 'object', properties: [] } })
  assert.deepEqual(badProperties.parameters, { type: 'object', properties: {} })
})

test('two messages in one chunk are both read, and a partial line waits', () => {
  const one = encodeMessage({ jsonrpc: '2.0', id: 1, result: { ok: true } })
  const two = encodeMessage({ jsonrpc: '2.0', id: 2, result: { ok: false } })
  const partial = two.slice(0, 10)

  const first = decodeMessages(one + two + partial)
  assert.equal(first.messages.length, 2, 'a message glued to another was lost')
  assert.equal(first.rest, partial, 'the trailing partial line was consumed')

  const second = decodeMessages(first.rest + two.slice(10))
  assert.equal(second.messages.length, 1, 'the completed line was not read')
  assert.equal(second.rest, '')
})

test('a line that is not json is reported, not swallowed', () => {
  // A server printing a banner to stdout is a server whose next message will look corrupt.
  const decoded = decodeMessages('Welcome to my server\n{"jsonrpc":"2.0","id":1,"result":{}}\n')
  assert.equal(decoded.messages.length, 1)
  assert.equal(decoded.problems.length, 1)
  assert.match(decoded.problems[0] ?? '', /Welcome/)
})

test('an error object becomes the sentence a person needs', () => {
  assert.equal(errorFrom({ result: {} }), null)
  assert.equal(errorFrom({ error: 'nope' }), 'nope')
  assert.equal(errorFrom({ error: { code: -32601, message: 'no such tool' } }), 'no such tool (-32601)')
  assert.equal(errorFrom(null), null)
})

test('tool results become text, and an image is named rather than inlined', () => {
  assert.equal(resultText({ content: [{ type: 'text', text: 'hello' }] }), 'hello')
  assert.equal(
    resultText({ content: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }] }),
    '[image image/png]',
    'an image was inlined into the transcript'
  )
  assert.equal(resultText({ content: [{ type: 'text', text: 'x' }], isError: true }), 'error: x')
  assert.equal(resultText('plain'), 'plain')
  // A result with no content array is shown as json rather than as '' or [object Object].
  assert.match(resultText({ data: 1 }), /"data":1/)
})
