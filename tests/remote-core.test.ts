/**
 * @kind detection
 *
 * Remote access's pure pieces: the key's shape and rotation, the allowlist that decides what a
 * remote agent may call, the cloudflared command (the token must not be in the argument list), the
 * release checksum, and the audit log.
 *
 * These are the parts a security review can read without starting a browser or reaching the
 * network. The server and the profile boundary are exercised in remote-server.test.ts against a
 * real local socket; this file pins the rules they enforce.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'

import {
  NEW_REMOTE_PROFILE,
  REMOTE_AUTO_OFF,
  REMOTE_TOOL_NAMES,
  cleanHostname,
  mcpEndpoint,
  needsSignInWarning,
  remoteRefusal,
  remoteSnippets,
  tunnelTokenFrom
} from '../src/shared/remote'
import { AuditLog } from '../src/main/audit-log'
import { idleExpired } from '../src/main/remote-access'
import {
  CloudflaredError,
  cloudflaredAsset,
  installCloudflared,
  quickTunnelUrl,
  tarMember,
  tunnelCommand
} from '../src/main/cloudflared'
import { RemoteSecretStore } from '../src/main/remote-secrets'

const scratch = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix))

const codec = {
  available: () => true,
  seal: (text: string) => Buffer.from(Buffer.from(text, 'utf8').toString('base64'), 'utf8'),
  unseal: (sealed: Buffer) => Buffer.from(sealed.toString('utf8'), 'base64').toString('utf8')
}

test('a key is 32 random URL-safe bytes, and rotation replaces it on disk', () => {
  const dir = scratch('aster-remote-key-')
  try {
    const store = new RemoteSecretStore(join(dir, 'secrets'), codec)
    const first = store.ensureToken()
    assert.match(first, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(store.ensureToken(), first, 'ensureToken must not replace an existing key')
    const rotated = store.rotateToken()
    assert.notEqual(rotated, first)
    assert.equal(store.token(), rotated)
    // The file holds sealed text, never the key itself.
    const sealed = readFileSync(join(dir, 'secrets'), 'utf8')
    assert.ok(!sealed.includes(rotated))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a keychain that cannot open the sealed file yields no key rather than a crash', () => {
  const dir = scratch('aster-remote-key-broken-')
  try {
    const file = join(dir, 'secrets')
    const writer = new RemoteSecretStore(file, codec)
    writer.ensureToken()
    const reader = new RemoteSecretStore(file, {
      available: () => true,
      seal: codec.seal,
      unseal: () => {
        throw new Error('keychain changed')
      }
    })
    assert.equal(reader.token(), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a tunnel token is accepted alone or from the whole cloudflared line, and nothing short', () => {
  const token = 'A'.repeat(40)
  assert.equal(tunnelTokenFrom(token), token)
  assert.equal(tunnelTokenFrom(`cloudflared tunnel run --token ${token}`), token)
  assert.equal(tunnelTokenFrom('short'), null)
  assert.equal(tunnelTokenFrom(''), '')
  assert.equal(tunnelTokenFrom('has spaces'), null)
})

test('only web-page tools are allowed; skills, files and unknown tools are refused', () => {
  for (const tool of REMOTE_TOOL_NAMES) {
    const args = tool === 'open_tab' || tool === 'navigate_tab' ? { tabId: 1, url: 'https://example.com' } : {}
    assert.equal(remoteRefusal(tool, args), null, tool)
  }
  for (const tool of ['list_skills', 'read_skill', 'fetch_page', 'confirm_action', 'mcp__x__y', 'js', '', undefined]) {
    assert.match(remoteRefusal(tool, {}) ?? '', /isn’t available over remote access/, String(tool))
  }
  assert.match(remoteRefusal(undefined, undefined) ?? '', /isn’t available/)
  assert.match(
    remoteRefusal('read_tab', { tabId: 1, files: ['/etc/passwd'] }) ?? '',
    /Local files/
  )
})

test('only web addresses can be opened remotely', () => {
  const open = (url: unknown): string | null => remoteRefusal('open_tab', { url })
  const navigate = (url: unknown): string | null => remoteRefusal('navigate_tab', { tabId: 1, url })
  assert.equal(open('https://example.com/a'), null)
  assert.equal(open('http://localhost:3000'), null)
  assert.equal(open('about:blank'), null)
  for (const url of ['file:///etc/passwd', 'aster://settings', 'javascript:alert(1)', 'data:text/html,x', 'a.com', 7]) {
    assert.match(open(url) ?? '', /Only web addresses/, String(url))
    assert.match(navigate(url) ?? '', /Only web addresses/, String(url))
  }
})

test('the setup snippet points at /mcp and carries the key in a header', () => {
  assert.equal(mcpEndpoint('https://a.trycloudflare.com/'), 'https://a.trycloudflare.com/mcp')
  const { claudeCode, json } = remoteSnippets('https://a.trycloudflare.com', 'KEY')
  assert.equal(
    claudeCode,
    'claude mcp add --transport http aster-remote https://a.trycloudflare.com/mcp --header "Authorization: Bearer KEY"'
  )
  assert.deepEqual(JSON.parse(json), {
    mcpServers: {
      'aster-remote': {
        type: 'http',
        url: 'https://a.trycloudflare.com/mcp',
        headers: { Authorization: 'Bearer KEY' }
      }
    }
  })
})

test('a public hostname is cleaned, and single labels are refused', () => {
  assert.equal(cleanHostname(' https://aster.example.com/path '), 'aster.example.com')
  assert.equal(cleanHostname('aster.example.com'), 'aster.example.com')
  assert.equal(cleanHostname('localhost'), '')
  assert.equal(cleanHostname(''), '')
})

test('the sign-in warning covers every Profile but the empty one and the app-made one', () => {
  assert.equal(needsSignInWarning(NEW_REMOTE_PROFILE, null), false)
  assert.equal(needsSignInWarning('own', 'own'), false)
  assert.equal(needsSignInWarning('default', 'own'), true)
  assert.equal(needsSignInWarning('other', null), true)
})

test('24 hours unused turns it off; 0 never does', () => {
  const hour = 3_600_000
  assert.equal(idleExpired(0, 23 * hour, 24), false)
  assert.equal(idleExpired(0, 24 * hour, 24), true)
  assert.equal(idleExpired(0, 1_000 * hour, 0), false)
  assert.ok(REMOTE_AUTO_OFF.includes(24))
})

test('the cloudflared command keeps the tunnel token out of the argument list', () => {
  const quick = tunnelCommand({ kind: 'quick', port: 4321 }, { PATH: '/bin' })
  assert.deepEqual(quick.args, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:4321'])
  assert.equal(quick.env.TUNNEL_TOKEN, undefined)

  const named = tunnelCommand({ kind: 'named', token: 'secret-token' }, { PATH: '/bin' })
  assert.deepEqual(named.args, ['tunnel', '--no-autoupdate', 'run'])
  assert.ok(!named.args.some((argument) => argument.includes('secret-token')), 'the token is in the arguments')
  assert.equal(named.env.TUNNEL_TOKEN, 'secret-token')
  assert.equal(named.env.PATH, '/bin')
})

test('the quick link is read from cloudflared output, not from its banner', () => {
  assert.equal(
    quickTunnelUrl('2026-11-18T10:00:00Z INF |  https://happy-tree-words.trycloudflare.com  |'),
    'https://happy-tree-words.trycloudflare.com'
  )
  assert.equal(quickTunnelUrl('INF Requesting new quick Tunnel on trycloudflare.com...'), null)
})

test('the release asset is chosen per platform, and unsupported ones get none', () => {
  assert.deepEqual(cloudflaredAsset('darwin', 'arm64'), { name: 'cloudflared-darwin-arm64.tgz', archive: true })
  assert.deepEqual(cloudflaredAsset('darwin', 'x64'), { name: 'cloudflared-darwin-amd64.tgz', archive: true })
  assert.deepEqual(cloudflaredAsset('win32', 'x64'), { name: 'cloudflared-windows-amd64.exe', archive: false })
  assert.deepEqual(cloudflaredAsset('linux', 'arm64'), { name: 'cloudflared-linux-arm64', archive: false })
  assert.equal(cloudflaredAsset('win32', 'ia32'), null)
})

/** A one-file ustar archive. */
function tarOf(name: string, data: Buffer): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0)
  header.write('0000755\0', 100)
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
  header.write('0', 156)
  header.write('ustar\0', 257)
  const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512)
  data.copy(padded)
  return Buffer.concat([header, padded, Buffer.alloc(1_024)])
}

test('a program is used only when its bytes match the sha256 GitHub publishes', async () => {
  const program = Buffer.from('#!/bin/sh\necho cloudflared\n')
  const archive = gzipSync(tarOf('cloudflared', program))
  assert.deepEqual(tarMember(tarOf('./cloudflared', program), 'cloudflared'), program)
  const digest = (bytes: Buffer): string => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  const fetchWith = (asset: Buffer, claimed: string) => async (url: string): Promise<Response> =>
    url.includes('api.github.com')
      ? Response.json({
          tag_name: '2026.11.0',
          assets: [
            {
              name: 'cloudflared-darwin-arm64.tgz',
              digest: claimed,
              size: asset.length,
              browser_download_url: 'https://github.com/x/cloudflared-darwin-arm64.tgz'
            }
          ]
        })
      : new Response(new Uint8Array(asset))

  const dir = scratch('aster-cloudflared-')
  try {
    const shares: number[] = []
    const path = await installCloudflared({
      dir,
      platform: 'darwin',
      arch: 'arm64',
      fetch: fetchWith(archive, digest(archive)),
      progress: (share) => shares.push(share)
    })
    assert.deepEqual(readFileSync(path), program)
    assert.equal(shares.at(-1), 1)

    // The verified file is reused, not fetched again.
    const again = await installCloudflared({
      dir,
      platform: 'darwin',
      arch: 'arm64',
      fetch: () => Promise.reject(new Error('must not fetch')),
      progress: () => {}
    })
    assert.equal(again, path, 'the verified file was fetched again')

    rmSync(path)
    await assert.rejects(
      installCloudflared({
        dir,
        platform: 'darwin',
        arch: 'arm64',
        fetch: fetchWith(archive, digest(Buffer.from('another file'))),
        progress: () => {}
      }),
      (error: unknown) => error instanceof CloudflaredError && error.failure === 'mismatch'
    )
    await assert.rejects(
      installCloudflared({
        dir,
        platform: 'darwin',
        arch: 'arm64',
        fetch: fetchWith(archive, ''),
        progress: () => {}
      }),
      (error: unknown) => error instanceof CloudflaredError && error.failure === 'unverified'
    )
    await assert.rejects(
      installCloudflared({ dir, platform: 'aix', arch: 'x64', fetch: fetchWith(archive, ''), progress: () => {} }),
      (error: unknown) => error instanceof CloudflaredError && error.failure === 'unsupported'
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the audit log keeps one entry per line, newest first, and never a pasted newline', () => {
  const dir = scratch('aster-audit-')
  try {
    const file = join(dir, 'audit-log.jsonl')
    let now = 1_000
    const log = new AuditLog(file, () => now)
    log.append({ event: 'session-opened', client: 'claude-code' })
    now = 2_000
    log.append({ event: 'tool-refused', detail: 'js: not allowed\r\nINJECTED', client: 'claude-code', ok: false })
    const entries = log.list()
    assert.equal(entries.length, 2)
    assert.equal(entries[0]?.event, 'tool-refused')
    assert.ok(!entries[0]?.detail?.includes('\n'))
    assert.equal(existsSync(file), true)
    assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
