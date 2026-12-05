/**
 * @kind regression
 *
 * The loopback endpoint a coding-agent CLI calls. Two contracts keep it from being a hole in the
 * conversation's rules: the token decides who may talk at all, and the per-turn allowlist decides
 * what they may execute. `request.tools` used to reach Claude's `--allowedTools` only, while this
 * endpoint served every tool Aster had - so a turn that declared no tools could still open tabs.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { startToolEndpoint, type ToolEndpointHost } from '../src/agent/tool-endpoint'

const tool = (name: string) => ({
  name,
  description: `${name} description`,
  parameters: { type: 'object' as const, properties: {}, additionalProperties: false as const }
})

const hostFor = (call: ToolEndpointHost['call']) => {
  let allowed: readonly string[] = []
  const host: ToolEndpointHost = {
    tools: [tool('read_tab'), tool('open_tab')],
    allowedTools: () => allowed,
    setAllowedTools: (names) => {
      allowed = [...names]
    },
    call
  }
  return host
}

const call = async (endpoint: { url: string; token: string }, name: string, args: unknown = {}) => {
  const response = await fetch(`${endpoint.url}/call?token=${endpoint.token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, arguments: args })
  })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

test('a request without the token is refused before any tool list or call', async () => {
  const endpoint = await startToolEndpoint(hostFor(async () => ({ ok: true })))
  try {
    const response = await fetch(`${endpoint.url}/tools`)
    assert.equal(response.status, 401)
    const body = (await response.json()) as { error?: string }
    assert.equal(body.error, 'unauthorized')
  } finally {
    await endpoint.close()
  }
})

test('the tool list is the turn allowlist, not everything the process knows', async () => {
  const host = hostFor(async () => ({ ok: true }))
  const endpoint = await startToolEndpoint(host)
  try {
    host.setAllowedTools(['read_tab'])
    const response = await fetch(`${endpoint.url}/tools?token=${endpoint.token}`)
    const body = (await response.json()) as { tools: Array<{ name: string }> }
    assert.deepEqual(body.tools.map((entry) => entry.name), ['read_tab'])

    host.setAllowedTools([])
    const empty = await fetch(`${endpoint.url}/tools?token=${endpoint.token}`)
    const emptyBody = (await empty.json()) as { tools: unknown[] }
    assert.deepEqual(emptyBody.tools, [], 'a turn with no tools lists none')
  } finally {
    await endpoint.close()
  }
})

test('a call outside the allowlist is refused and never reaches the executor', async () => {
  const called: string[] = []
  const host = hostFor(async (name) => {
    called.push(name)
    return { ok: true }
  })
  const endpoint = await startToolEndpoint(host)
  try {
    host.setAllowedTools(['read_tab'])
    const denied = await call(endpoint, 'open_tab', { url: 'https://example.com' })
    assert.equal(denied.body.isError, true)
    assert.match(JSON.stringify(denied.body), /not enabled for this turn/)
    assert.deepEqual(called, [], 'the executor must not see a tool the turn did not declare')

    const allowed = await call(endpoint, 'read_tab')
    assert.equal(allowed.body.isError, undefined)
    assert.deepEqual(called, ['read_tab'])
  } finally {
    await endpoint.close()
  }
})

test('a tool that throws comes back as a tool error, not as a dead endpoint', async () => {
  const host = hostFor(async () => {
    throw new Error('that tab is gone')
  })
  const endpoint = await startToolEndpoint(host)
  try {
    host.setAllowedTools(['read_tab'])
    const denied = await call(endpoint, 'read_tab')
    assert.equal(denied.status, 200)
    assert.equal(denied.body.isError, true)
    assert.match(JSON.stringify(denied.body), /that tab is gone/)
  } finally {
    await endpoint.close()
  }
})

test('a request body over the limit is refused instead of buffered forever', async () => {
  const endpoint = await startToolEndpoint(hostFor(async () => ({ ok: true })))
  try {
    const huge = 'x'.repeat(1_100_000)
    const response = await fetch(`${endpoint.url}/call?token=${endpoint.token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: huge
    })
    const body = (await response.json()) as Record<string, unknown>
    assert.equal(body.isError, true)
    assert.match(JSON.stringify(body), /too large/)
  } finally {
    await endpoint.close()
  }
})

test('an empty tool name is a client error', async () => {
  const endpoint = await startToolEndpoint(hostFor(async () => ({ ok: true })))
  try {
    const response = await call(endpoint, '')
    assert.equal(response.status, 400)
  } finally {
    await endpoint.close()
  }
})
