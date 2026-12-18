/**
 * @kind detection
 *
 * Remote access's server and its Profile boundary, over a real local socket.
 *
 * The server is the part that must be wrong only in ways the wire shows: a missing or wrong key, a
 * page's Origin, a refused tool, a session id that is not this server's. The tools are the part
 * that must be wrong only in ways a tab list shows: a session opened for one Profile may not read,
 * navigate or close another Profile's tab, and a private tab is outside every session.
 *
 * The client is `tests/fixtures/remote-mcp-client.ts`, a real MCP client speaking JSON-RPC over
 * HTTP with the Authorization header the production client cannot send yet.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import type { TabInfo } from '../src/shared/types'
import { REMOTE_REFUSED_CODE, makeKey } from '../src/shared/remote'
import { RemoteServer, bearerToken, sameToken, waitAfter } from '../src/main/remote-server'
import { accessFor, type ExternalGrant } from '../src/main/tab-ownership'
import { createRemoteTools, type RemoteToolSession } from '../src/main/remote-tools'
import { RemoteMcpClient, replyIsError, replyText } from './fixtures/remote-mcp-client'

const tab = (id: number, profileId: string | null, extra: Partial<TabInfo> = {}): TabInfo => ({
  id,
  title: `Tab ${id}`,
  url: `https://example.com/${id}`,
  displayUrl: `example.com/${id}`,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  agent: true,
  group: 'Remote',
  color: 'blue',
  crashed: false,
  ...(profileId === null ? { private: true } : { profileId }),
  ...extra
})

const makeBrowser = () => {
  const calls: string[] = []
  const tabs = [tab(1, 'p1'), tab(2, 'p2'), tab(3, null), tab(4, 'p1', { url: 'file:///etc/passwd' })]
  return {
    calls,
    listTabs: () => tabs,
    accessibleToCaller: (_caller: string, id: number, grant?: { profile: string }) => id === 1 && grant?.profile === 'p1',
    ownsTab: (_caller: string, id: number) => id === 1,
    readTab: async (id?: number) => {
      calls.push(`read:${id}`)
      return { tabId: id, text: `text ${id}` }
    },
    screenshotTab: async (id?: number) => {
      calls.push(`shot:${id}`)
      return { tabId: id, dataUrl: 'data:image/png;base64,AA==' }
    },
    openAgentTab: async (url: string, group?: string, profileId?: string, owner?: string) => {
      calls.push(`open:${profileId}:${url}:${group}:${owner}`)
      return tab(9, profileId ?? null)
    },
    navigateAgentTab: async (id: number, url: string) => {
      calls.push(`nav:${id}:${url}`)
      return tab(id, 'p1')
    },
    closeAgentTab: async (id: number) => {
      calls.push(`close:${id}`)
      return { closed: true }
    }
  }
}

test('the key matches only itself, and is read only from a Bearer header', () => {
  const key = 'a'.repeat(43)
  assert.equal(sameToken(key, key), true)
  assert.equal(sameToken(`${key.slice(1)}b`, key), false)
  assert.equal(sameToken(key.slice(1), key), false)
  assert.equal(sameToken('', key), false)
  assert.equal(sameToken(null, key), false)
  assert.equal(sameToken('', null), false)
  assert.equal(bearerToken('Bearer abc-DEF_1'), 'abc-DEF_1')
  assert.equal(bearerToken(['Bearer abc']), 'abc')
  assert.equal(bearerToken(`Basic ${key}`), null)
  assert.equal(bearerToken('Bearer a b'), null)
  assert.equal(bearerToken(undefined), null)
})

test('wrong keys are free a few times, then the wait doubles up to five minutes', () => {
  assert.equal(waitAfter(1), 0)
  assert.equal(waitAfter(4), 0)
  assert.equal(waitAfter(5), 1_000)
  assert.equal(waitAfter(6), 2_000)
  assert.equal(waitAfter(100), 5 * 60_000)
})

test('a remote session lists only its Profile’s tabs and refuses every other tab', async () => {
  const browser = makeBrowser()
  const tools = createRemoteTools({ profileId: 'p1', caller: 'external:test', browser })
  assert.deepEqual(
    tools.listTools().map((spec) => spec.name),
    ['list_tabs', 'read_tab', 'screenshot_tab', 'open_tab', 'navigate_tab', 'close_tab']
  )

  const listed = (await tools.callTool('list_tabs', {})) as Array<{ id: number }>
  assert.deepEqual(
    listed.map((entry) => entry.id),
    [1],
    'a tab from another Profile, a private tab, or a local file was listed'
  )

  // Another Profile's tab, a private tab and a local file are refused before the browser sees them.
  await assert.rejects(tools.callTool('read_tab', { tabId: 2 }), /not in this remote session’s Profile/)
  await assert.rejects(tools.callTool('read_tab', { tabId: 3 }), /not in this remote session’s Profile/)
  await assert.rejects(tools.callTool('read_tab', { tabId: 4 }), /not a web page/)
  await assert.rejects(tools.callTool('read_tab', {}), /must be a tab id/)
  await assert.rejects(tools.callTool('navigate_tab', { tabId: 2, url: 'https://example.com' }), /not in this remote session/)
  await assert.rejects(tools.callTool('close_tab', { tabId: 2 }), /not in this remote session/)
  assert.deepEqual(browser.calls, [], 'a refused tab reached the browser')

  await tools.callTool('read_tab', { tabId: 1 })
  assert.deepEqual(browser.calls, ['read:1'])

  await tools.callTool('open_tab', { url: 'https://example.com/a' })
  assert.deepEqual(browser.calls.at(-1), 'open:p1:https://example.com/a:Remote:external:test')
  await tools.callTool('navigate_tab', { tabId: 1, url: 'https://example.com/b' })
  assert.deepEqual(browser.calls.at(-1), 'nav:1:https://example.com/b')
  await tools.callTool('close_tab', { tabId: 1 })
  assert.deepEqual(browser.calls.at(-1), 'close:1')

  // The allowlist is enforced here too, not only by the server in front of it.
  await assert.rejects(tools.callTool('list_skills', {}), /isn’t available over remote access/)
  await assert.rejects(tools.callTool('open_tab', { url: 'file:///etc/passwd' }), /Only web addresses/)
})

test('an external session reads its own and the foreground user tab, but writes only its own', async () => {
  const own = tab(9, 'p1', { agent: true })
  const user = tab(10, 'p1')
  const other = tab(11, 'p1')
  const owners = new Map([
    [9, 'external:s1'],
    [10, 'user'],
    [11, 'external:s2']
  ])
  const browser = {
    listTabs: () => [own, user, other],
    accessibleToCaller: (caller: string, id: number, grant?: ExternalGrant) => {
      const entry = [own, user, other].find((candidate) => candidate.id === id)
      return entry !== undefined
        ? accessFor(
            caller,
            {
              id,
              owner: owners.get(id),
              profileId: entry.profileId,
              private: entry.private,
              url: entry.url
            },
            id === 10 ? 10 : null,
            grant
          )
        : false
    },
    ownsTab: (caller: string, id: number) => owners.get(id) === caller,
    readTab: async (id?: number) => ({ tabId: id, text: `text ${id}` }),
    screenshotTab: async (id?: number) => ({ tabId: id, dataUrl: 'data:image/png;base64,AA==' }),
    openAgentTab: async (url: string, _group?: string, profileId?: string) => tab(12, profileId ?? 'p1', { url }),
    navigateAgentTab: async (id: number, url: string) => ({ ...(id === 9 ? own : user), url }),
    closeAgentTab: async () => ({ closed: true })
  }
  const tools = createRemoteTools({ profileId: 'p1', caller: 'external:s1', browser })
  const listed = (await tools.callTool('list_tabs', {})) as Array<{ id: number }>
  assert.deepEqual(listed.map((entry) => entry.id), [9, 10])
  await tools.callTool('read_tab', { tabId: 10 })
  await assert.rejects(tools.callTool('read_tab', { tabId: 11 }), /not accessible/)
  await tools.callTool('navigate_tab', { tabId: 9, url: 'https://new.test/' })
  await assert.rejects(tools.callTool('navigate_tab', { tabId: 10, url: 'https://new.test/' }), /only navigate a tab it opened/)
  await assert.rejects(tools.callTool('close_tab', { tabId: 10 }), /only close a tab it opened/)
})

test('the server: 401 without the key, pages refused, tools narrowed, calls refused', async () => {
  const key = 'k'.repeat(43)
  const browser = makeBrowser()
  const logs: string[] = []
  const openedSessions: string[] = []
  const server = new RemoteServer({
    token: () => key,
    allowedOrigins: () => [],
    open: (_client, sessionId) => {
      openedSessions.push(sessionId)
      return createRemoteTools({
        profileId: 'p1',
        caller: `external:${sessionId}`,
        browser,
        log: ({ tool, ok, reason }) => logs.push(`tool ${tool} ${ok ? 'ok' : 'refused'}${reason === undefined ? '' : `: ${reason}`}`)
      })
    },
    log: (text) => logs.push(text)
  })
  const port = await server.listen(0)
  const url = `http://127.0.0.1:${port}/mcp`
  const hello = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } }
  }
  try {
    const anonymous = new RemoteMcpClient(url, '')
    const none = await anonymous.post(hello)
    assert.equal(none.status, 401)
    assert.equal(none.headers.get('www-authenticate'), 'Bearer')
    assert.equal((await new RemoteMcpClient(url, `${key.slice(1)}x`).post(hello)).status, 401)
    const page = new RemoteMcpClient(url, key)
    assert.equal((await page.post(hello, { Origin: 'https://evil.example' })).status, 403)
    assert.equal((await fetch(`http://127.0.0.1:${port}/other`, { headers: { Authorization: `Bearer ${key}` } })).status, 404)
    assert.equal(server.size, 0, 'a refused request opened a session')
    assert.ok(logs.some((line) => line.includes('without the right key')))
    assert.ok(!logs.some((line) => line.includes(key)), 'the key was logged')

    const client = new RemoteMcpClient(url, key)
    const init = await client.initialize()
    assert.equal(init.status, 200)
    assert.ok(client.sessionId !== null)
    const serverInfo = init.reply.result as { serverInfo?: { name?: string } }
    assert.equal(serverInfo.serverInfo?.name, 'aster-remote')
    assert.equal(server.size, 1)
    assert.match(openedSessions[0] ?? '', /^[0-9a-f-]{36}$/)
    assert.deepEqual(server.liveOwners(), [`external:${client.sessionId}`], 'a live session is absent from the owner set')
    assert.equal(await client.initialized(), 202)

    const listed = await client.request('tools/list')
    const tools = (listed.reply.result as { tools?: Array<{ name: string }> }).tools ?? []
    assert.deepEqual(tools.map((tool) => tool.name), ['list_tabs', 'read_tab', 'screenshot_tab', 'open_tab', 'navigate_tab', 'close_tab'])

    const refused = await client.call('list_skills', {})
    assert.equal(refused.reply.error?.code, REMOTE_REFUSED_CODE)
    assert.ok(logs.some((line) => line.startsWith('refused list_skills for claude-code')))

    assert.match((await client.call('open_tab', { url: 'file:///etc/passwd' })).reply.error?.message ?? '', /Only web addresses/)

    const listedTabs = await client.call('list_tabs')
    const tabs = JSON.parse(replyText(listedTabs.reply)) as Array<{ id: number }>
    assert.deepEqual(tabs.map((entry) => entry.id), [1])

    const foreign = await client.call('read_tab', { tabId: 2 })
    assert.equal(replyIsError(foreign.reply), true)
    assert.match(replyText(foreign.reply), /not in this remote session’s Profile/)

    const own = await client.call('read_tab', { tabId: 1 })
    assert.equal(replyIsError(own.reply), false)
    assert.deepEqual(JSON.parse(replyText(own.reply)), { tabId: 1, text: 'text 1' })

    // A session id this server does not know, and a request with no session at all.
    const stranger = await client.post({ jsonrpc: '2.0', id: 99, method: 'tools/list' }, { 'mcp-session-id': 'nope' })
    assert.equal(stranger.status, 404)
    const noSession = new RemoteMcpClient(url, key)
    assert.equal((await noSession.request('tools/list')).status, 400)

    // Stop (or a new key, or another Profile): every session ends and its id stops working.
    await server.closeSessions()
    assert.equal(server.size, 0)
    assert.deepEqual(server.liveOwners(), [], 'a closed session still appeared live')
    assert.equal((await client.request('tools/list')).status, 404)
  } finally {
    await server.close()
  }
})

test('a caller that keeps sending wrong keys waits, even with the right key', async () => {
  const server = new RemoteServer({
    token: () => 'right',
    allowedOrigins: () => [],
    open: () => {
      throw new Error('never opened')
    },
    log: () => {}
  })
  const port = await server.listen(0)
  try {
    const url = `http://127.0.0.1:${port}/mcp`
    const call = (key: string): Promise<Response> =>
      fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: '{}'
      })
    for (let attempt = 0; attempt < 5; attempt++) assert.equal((await call('wrong')).status, 401)
    const waiting = await call('right')
    assert.equal(waiting.status, 429)
    assert.ok(Number(waiting.headers.get('retry-after')) >= 1)
  } finally {
    await server.close()
  }
})

test('per-device keys: each opens its own sessions, and revoking one closes only those', async () => {
  const keyA = makeKey({ id: 'key-a', name: 'Laptop', token: 'token-a', now: 1 })
  const keyB = makeKey({ id: 'key-b', name: 'Phone', token: 'token-b', now: 2 })
  const used: Array<{ keyId: string; ip: string }> = []
  const openedWith: string[] = []
  const closed: string[] = []
  const server = new RemoteServer({
    keys: () => [keyA, keyB],
    allowedOrigins: () => [],
    open: (_client, sessionId, keyId): RemoteToolSession => {
      openedWith.push(`${keyId}:${sessionId}`)
      return {
        listTools: () => [],
        callTool: async () => 'ok',
        close: async () => {
          closed.push(sessionId)
        }
      }
    },
    log: () => {},
    used: (keyId, ip) => used.push({ keyId, ip })
  })
  const port = await server.listen(0)
  try {
    const url = `http://127.0.0.1:${port}/mcp`
    const a = new RemoteMcpClient(url, 'token-a')
    const b = new RemoteMcpClient(url, 'token-b')
    const aAgain = new RemoteMcpClient(url, 'token-a')
    assert.equal((await a.initialize()).status, 200)
    assert.equal((await b.initialize()).status, 200)
    assert.equal((await aAgain.initialize()).status, 200)
    assert.equal(server.size, 3)
    assert.equal(server.sizeOf('key-a'), 2)
    assert.equal(server.sizeOf('key-b'), 1)
    assert.equal(openedWith.some((entry) => entry.startsWith('key-b:')), true)
    assert.equal(openedWith.filter((entry) => entry.startsWith('key-a:')).length, 2)
    assert.deepEqual(
      used.map((entry) => entry.keyId).sort(),
      ['key-a', 'key-a', 'key-b']
    )
    assert.equal(used.every((entry) => entry.ip.length > 0), true)

    // Revoking key B ends its session and leaves A's sessions working.
    await server.closeSessions('key-b')
    assert.equal(server.size, 2)
    assert.equal(server.sizeOf('key-a'), 2)
    assert.equal(closed.length, 1)
    assert.equal((await b.request('tools/list')).status, 404)
    assert.equal((await a.request('tools/list')).status, 200)
    assert.equal((await aAgain.request('tools/list')).status, 200)

    // A key not in the list is refused, even with the right shape.
    assert.equal((await new RemoteMcpClient(url, 'token-c').initialize()).status, 401)
  } finally {
    await server.close()
  }
})
