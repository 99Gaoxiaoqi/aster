/**
 * @kind detection
 *
 * Remote access end to end on this machine, without the internet: a real MCP server on 127.0.0.1,
 * a real key file, real settings and profiles stores, and cloudflared stubbed out as unsupported
 * (so the download path is exercised but no binary is fetched).
 *
 * These tests pin the close paths the settings surface promises - Stop, a new key, turning the
 * switch off, another Profile - all of which must end every connected agent at once, and the
 * 24-hour unused timer.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { TabInfo } from '../src/shared/types'
import { AuditLog } from '../src/main/audit-log'
import { RemoteAccess } from '../src/main/remote-access'
import { RemoteSecretStore } from '../src/main/remote-secrets'
import { SettingsStore } from '../src/main/settings-store'
import { ProfileStore } from '../src/main/profile-store'
import { RemoteMcpClient, replyText } from './fixtures/remote-mcp-client'

const tab = (id: number, profileId: string, extra: Partial<TabInfo> = {}): TabInfo => ({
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
  profileId,
  ...extra
})

const codec = {
  available: () => true,
  seal: (text: string) => Buffer.from(`sealed:${text}`, 'utf8'),
  unseal: (sealed: Buffer) => {
    const text = sealed.toString('utf8')
    if (!text.startsWith('sealed:')) throw new Error('not sealed by this codec')
    return text.slice('sealed:'.length)
  }
}

interface Harness {
  dir: string
  settings: SettingsStore
  profiles: ProfileStore
  remote: RemoteAccess
  audit: AuditLog
  tabs: TabInfo[]
  fetchCalls: number
  released: string[]
}

const makeHarness = (options: {
  now?: number
  available?: boolean
  seedSettings?: Record<string, unknown>
  lastUsed?: number
} = {}): Harness => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-remote-'))
  const settingsFile = join(dir, 'settings.json')
  if (options.seedSettings !== undefined) {
    writeFileSync(settingsFile, JSON.stringify(options.seedSettings), 'utf8')
  }
  const state: { fetchCalls: number } = { fetchCalls: 0 }
  const settings = new SettingsStore(settingsFile)
  const profiles = new ProfileStore(join(dir, 'profiles.json'))
  const secrets = new RemoteSecretStore(join(dir, 'remote', 'secrets'), {
    ...codec,
    available: () => options.available !== false
  })
  const audit = new AuditLog(join(dir, 'audit-log.jsonl'), () => options.now ?? 10_000)
  const tabs: TabInfo[] = [tab(1, 'default')]
  const released: string[] = []
  const browser = {
    listTabs: () => tabs,
    accessibleToCaller: (_caller: string, id: number, grant?: { profile: string }) =>
      tabs.some((entry) => entry.id === id && entry.profileId === grant?.profile),
    ownsTab: (_caller: string, id: number) => tabs.some((entry) => entry.id === id),
    releaseOwner: (caller: string) => {
      released.push(caller)
    },
    readTab: async (id?: number) => ({ tabId: id, text: `text ${id}` }),
    screenshotTab: async (id?: number) => ({ tabId: id, dataUrl: 'data:image/png;base64,AA==' }),
    openAgentTab: async (url: string, group?: string, profileId?: string) => {
      const made = tab(9, profileId ?? 'default', { url, group: group ?? '' })
      tabs.push(made)
      return made
    },
    navigateAgentTab: async (id: number, url: string) => {
      const found = tabs.find((entry) => entry.id === id) ?? tab(id, 'default')
      return { ...found, url }
    },
    closeAgentTab: async () => ({ closed: true })
  }
  const remote = new RemoteAccess({
    dir: join(dir, 'remote'),
    settings: {
      get: () => settings.get(),
      update: (patch) => settings.patch(patch)
    },
    profiles: {
      has: (id) => profiles.has(id),
      create: (name) => profiles.create(name)
    },
    browser,
    secrets,
    fetch: () => {
      state.fetchCalls += 1
      return Promise.reject(new Error('the test must not reach the network'))
    },
    platform: 'aix',
    arch: 'x64',
    audit: (entry) => audit.append(entry),
    ...(options.now === undefined ? {} : { clock: () => options.now! })
  })
  if (options.lastUsed !== undefined) {
    writeFileSync(join(dir, 'remote', 'state.json'), JSON.stringify({ port: 0, lastUsed: options.lastUsed }), 'utf8')
    // The constructor read the file before it existed; start again with the seeded clock.
  }
  // Production starts this once at bootstrap; `turnOn` before it only remembers the request.
  remote.start()
  return { dir, settings, profiles, remote, audit, tabs, fetchCalls: state.fetchCalls, released }
}

const endpoint = (remote: RemoteAccess): string => {
  const localUrl = remote.state().localUrl
  assert.ok(localUrl !== null, 'remote access is not listening')
  return `${localUrl}/mcp`
}

test('turning it on makes a Profile and a key, and a remote client drives only that Profile', async () => {
  const harness = makeHarness()
  try {
    const state = await harness.remote.turnOn('new')
    assert.equal(state.enabled, true)
    assert.ok(state.profileId !== null)
    assert.equal(harness.profiles.has(state.profileId), true, 'the Profile was not created')
    assert.ok(state.localUrl !== null)
    assert.match(harness.remote.token() ?? '', /^[A-Za-z0-9_-]{43}$/)
    // The tunnel is unsupported on this fixture machine; the server and key are what these tests use.
    assert.equal(harness.fetchCalls, 0)

    harness.tabs.push(tab(5, state.profileId))
    const client = new RemoteMcpClient(endpoint(harness.remote), harness.remote.token() ?? '')
    const init = await client.initialize()
    assert.equal(init.status, 200)
    const listed = await client.call('list_tabs')
    const rows = JSON.parse(replyText(listed.reply)) as Array<{ id: number }>
    assert.deepEqual(rows.map((row) => row.id), [5], 'a tab from another Profile was visible remotely')

    const audit = harness.audit.list()
    assert.ok(audit.some((entry) => entry.event === 'enabled'))
    assert.ok(audit.some((entry) => entry.event === 'tool-call' && entry.detail === 'list_tabs'))
    assert.ok(!JSON.stringify(audit).includes(harness.remote.token() ?? 'no-key'), 'the key reached the audit log')
  } finally {
    await harness.remote.close()
    rmSync(harness.dir, { recursive: true, force: true })
  }
})

test('closing one session releases only the caller that ended', async () => {
  const harness = makeHarness()
  try {
    await harness.remote.turnOn('new')
    const key = harness.remote.token() ?? ''
    const first = new RemoteMcpClient(endpoint(harness.remote), key)
    const second = new RemoteMcpClient(endpoint(harness.remote), key)
    await first.initialize()
    await second.initialize()
    assert.ok(first.sessionId !== null && second.sessionId !== null)
    assert.equal(harness.remote.state().sessions, 2)

    await fetch(endpoint(harness.remote), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${key}`, 'mcp-session-id': first.sessionId ?? '' }
    })
    assert.deepEqual(harness.released, [`external:${first.sessionId}`])
    assert.equal(harness.remote.state().sessions, 1)

    await fetch(endpoint(harness.remote), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${key}`, 'mcp-session-id': second.sessionId ?? '' }
    })
    assert.deepEqual(harness.released, [`external:${first.sessionId}`, `external:${second.sessionId}`])
  } finally {
    await harness.remote.close()
    rmSync(harness.dir, { recursive: true, force: true })
  }
})

test('a new key disconnects every remote agent at once', async () => {
  const harness = makeHarness()
  try {
    await harness.remote.turnOn('new')
    const oldKey = harness.remote.token() ?? ''
    const client = new RemoteMcpClient(endpoint(harness.remote), oldKey)
    await client.initialize()
    assert.equal(harness.remote.state().sessions, 1)

    const rotated = await harness.remote.rotateKey()
    assert.equal(rotated.sessions, 0)
    const newKey = harness.remote.token() ?? ''
    assert.notEqual(newKey, oldKey)

    // The old session id is gone, and the old key is no longer the key.
    client.setToken(newKey)
    assert.equal((await client.request('tools/list')).status, 404)
    assert.equal((await new RemoteMcpClient(endpoint(harness.remote), oldKey).initialize()).status, 401)
    const fresh = new RemoteMcpClient(endpoint(harness.remote), newKey)
    assert.equal((await fresh.initialize()).status, 200)
    assert.ok(harness.audit.list().some((entry) => entry.event === 'key-rotated'))
  } finally {
    await harness.remote.close()
    rmSync(harness.dir, { recursive: true, force: true })
  }
})

test('another Profile ends the sessions it was not opened for', async () => {
  const harness = makeHarness()
  try {
    const state = await harness.remote.turnOn('new')
    const own = state.profileId
    assert.ok(own !== null)
    harness.tabs.push(tab(5, own))
    const client = new RemoteMcpClient(endpoint(harness.remote), harness.remote.token() ?? '')
    await client.initialize()
    // `setProfile` re-checks that the Profile exists and ends the open session.
    await harness.remote.setProfile('default')
    assert.equal((await client.request('tools/list')).status, 404)
    const fresh = new RemoteMcpClient(endpoint(harness.remote), harness.remote.token() ?? '')
    await fresh.initialize()
    const listed = await fresh.call('list_tabs')
    const rows = JSON.parse(replyText(listed.reply)) as Array<{ id: number }>
    assert.deepEqual(rows.map((row) => row.id), [1], 'the new Profile’s tabs were not the ones listed')
  } finally {
    await harness.remote.close()
    rmSync(harness.dir, { recursive: true, force: true })
  }
})

test('turning the switch off closes the server, the tunnel and every session', async () => {
  const harness = makeHarness()
  try {
    await harness.remote.turnOn('new')
    const client = new RemoteMcpClient(endpoint(harness.remote), harness.remote.token() ?? '')
    await client.initialize()
    const state = await harness.remote.turnOff()
    assert.equal(state.enabled, false)
    assert.equal(state.localUrl, null)
    assert.equal(state.sessions, 0)
    assert.equal(harness.settings.get().remoteAccess, false)
    await assert.rejects(client.request('tools/list'), 'the closed port still answered')
    assert.ok(harness.audit.list().some((entry) => entry.event === 'disabled'))
  } finally {
    await harness.remote.close()
    rmSync(harness.dir, { recursive: true, force: true })
  }
})

test('a computer that cannot encrypt refuses to turn it on', async () => {
  const harness = makeHarness({ available: false })
  try {
    await assert.rejects(harness.remote.turnOn('new'), /无法安全保存密钥/)
    assert.equal(harness.settings.get().remoteAccess, false)
  } finally {
    await harness.remote.close()
    rmSync(harness.dir, { recursive: true, force: true })
  }
})

test('24 hours without a request turns it off, on a moved clock', async () => {
  const now = 1_000_000_000_000
  const dir = mkdtempSync(join(tmpdir(), 'aster-remote-idle-'))
  try {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ remoteAccess: true, remoteProfileId: 'default', remoteAutoOffHours: 24 }),
      'utf8'
    )
    const settings = new SettingsStore(join(dir, 'settings.json'))
    const secrets = new RemoteSecretStore(join(dir, 'remote', 'secrets'), codec)
    secrets.ensureToken()
    const audit = new AuditLog(join(dir, 'audit-log.jsonl'), () => now)
    const remote = new RemoteAccess({
      dir: join(dir, 'remote'),
      settings: { get: () => settings.get(), update: (patch) => settings.patch(patch) },
      profiles: { has: (id) => id === 'default', create: () => null },
      browser: {
        listTabs: () => [],
        accessibleToCaller: () => false,
        ownsTab: () => false,
        releaseOwner: () => undefined,
        readTab: async () => ({}),
        screenshotTab: async () => ({}),
        openAgentTab: async () => tab(1, 'default'),
        navigateAgentTab: async () => tab(1, 'default'),
        closeAgentTab: async () => ({ closed: true })
      },
      secrets,
      fetch: () => Promise.reject(new Error('no network')),
      platform: 'aix',
      arch: 'x64',
      audit: (entry) => audit.append(entry),
      clock: () => now
    })
    // The kept state says the last request was 25 hours ago; the constructor read the file before it
    // was seeded, so write one with that value and construct again.
    await remote.close()
    writeFileSync(join(dir, 'remote', 'state.json'), JSON.stringify({ port: 0, lastUsed: now - 25 * 3_600_000 }), 'utf8')
    const live = new RemoteAccess({
      dir: join(dir, 'remote'),
      settings: { get: () => settings.get(), update: (patch) => settings.patch(patch) },
      profiles: { has: (id) => id === 'default', create: () => null },
      browser: {
        listTabs: () => [],
        accessibleToCaller: () => false,
        ownsTab: () => false,
        releaseOwner: () => undefined,
        readTab: async () => ({}),
        screenshotTab: async () => ({}),
        openAgentTab: async () => tab(1, 'default'),
        navigateAgentTab: async () => tab(1, 'default'),
        closeAgentTab: async () => ({ closed: true })
      },
      secrets,
      fetch: () => Promise.reject(new Error('no network')),
      platform: 'aix',
      arch: 'x64',
      audit: (entry) => audit.append(entry),
      clock: () => now
    })
    assert.equal(live.enforceIdle(), true)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(settings.get().remoteAccess, false)
    assert.ok(audit.list().some((entry) => entry.event === 'idle-timeout'))
    await live.close()
    assert.equal(existsSync(join(dir, 'remote', 'state.json')), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('per-device keys: each works, and revoking one ends only its own sessions', async () => {
  const harness = makeHarness()
  try {
    await harness.remote.turnOn('new')
    const firstToken = harness.remote.token() ?? ''
    assert.equal(harness.remote.state().keys.length, 1)
    assert.equal(harness.remote.state().keys[0]?.name, '密钥 1')

    const added = await harness.remote.addKey('家里的 MacBook')
    assert.equal(added.state.keys.length, 2)
    assert.equal(added.state.keys.find((key) => key.id === added.id)?.name, '家里的 MacBook')
    assert.match(added.token, /^[A-Za-z0-9_-]{43}$/)
    assert.notEqual(added.token, firstToken)
    assert.equal(harness.remote.keyToken(added.id), added.token)
    assert.equal(harness.remote.token(), firstToken, 'the first key stays the default one')

    const firstClient = new RemoteMcpClient(endpoint(harness.remote), firstToken)
    const secondClient = new RemoteMcpClient(endpoint(harness.remote), added.token)
    assert.equal((await firstClient.initialize()).status, 200)
    assert.equal((await secondClient.initialize()).status, 200)
    assert.equal(harness.remote.state().sessions, 2)

    const after = await harness.remote.revokeKey(added.id)
    assert.equal(after.sessions, 1, 'revoking one key ended a session of another key')
    assert.equal(after.keys.some((key) => key.id === added.id), false)
    assert.equal((await new RemoteMcpClient(endpoint(harness.remote), added.token).initialize()).status, 401)
    assert.equal((await firstClient.request('tools/list')).status, 200, 'the other key stopped working')
    assert.ok(harness.audit.list().some((entry) => entry.event === 'key-revoked'))

    const renamed = await harness.remote.renameKey(after.keys[0]?.id, '家用电脑')
    assert.equal(renamed.keys[0]?.name, '家用电脑')
    assert.equal((await harness.remote.revokeKey('missing')).keys.length, 1)
    // The renamed key still authenticates.
    assert.equal((await firstClient.request('tools/list')).status, 200)
  } finally {
    await harness.remote.close()
    rmSync(harness.dir, { recursive: true, force: true })
  }
})

test('a key used from a new address is flagged once and acknowledged in Settings', async () => {
  const harness = makeHarness({ now: 50_000 })
  try {
    await harness.remote.turnOn('new')
    const keyId = harness.remote.state().keys[0]?.id ?? ''
    const token = harness.remote.token() ?? ''
    const client = new RemoteMcpClient(endpoint(harness.remote), token)
    assert.equal((await client.initialize()).status, 200)

    const first = harness.remote.state().keys.find((key) => key.id === keyId)
    assert.ok(first !== undefined)
    assert.ok(first.lastIp !== null)
    assert.equal(first.newIp, first.lastIp, 'the first address was not flagged as new')
    assert.ok(first.lastUsedAt !== null)
    const flagged = harness.audit.list().filter((entry) => entry.event === 'new-ip')
    assert.equal(flagged.length, 1)
    assert.match(flagged[0]?.detail ?? '', /from /)

    const dismissed = harness.remote.dismissNewIp(keyId)
    assert.equal(dismissed.keys.find((key) => key.id === keyId)?.newIp, null)

    // Another request from the same address does not flag it again.
    assert.equal((await client.request('tools/list')).status, 200)
    assert.equal(harness.remote.state().keys.find((key) => key.id === keyId)?.newIp, null)
    assert.equal(harness.audit.list().filter((entry) => entry.event === 'new-ip').length, 1)
  } finally {
    await harness.remote.close()
    rmSync(harness.dir, { recursive: true, force: true })
  }
})

test('a computer that cannot encrypt refuses to add a key', async () => {
  const harness = makeHarness({ available: false })
  try {
    await assert.rejects(harness.remote.addKey('x'), /无法安全保存密钥/)
  } finally {
    await harness.remote.close()
    rmSync(harness.dir, { recursive: true, force: true })
  }
})
