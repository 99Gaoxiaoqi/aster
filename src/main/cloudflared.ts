/**
 * Cloudflare's tunnel client, cloudflared, for remote access.
 *
 * The program is fetched from Cloudflare's GitHub release the first time it is needed and is only
 * ever run after its bytes match the sha256 digest GitHub publishes for that release asset. That
 * check is the whole security value of the download: a tunnel binary is a process that carries
 * internet traffic into this browser, so "the file arrived" is not the same as "Cloudflare's file
 * arrived", and an install without a digest is refused rather than trusted.
 *
 * Two things are deliberate:
 *
 *   The token never appears in an argument list. `ps` and Task Manager show a process's arguments
 *   to every account on the machine, so a named tunnel's token goes into the child's environment.
 *
 *   Nothing here imports Electron. The network is given (the app's `net.fetch`, so the user's proxy
 *   settings apply), which is also what lets the checksum and archive paths be tested without a
 *   release download or a tunnel.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

export const CLOUDFLARED_RELEASES_URL =
  'https://api.github.com/repos/cloudflare/cloudflared/releases/latest'

/** Why cloudflared could not be had. */
export type CloudflaredFailure = 'unsupported' | 'unverified' | 'mismatch' | 'network'

export class CloudflaredError extends Error {
  constructor(
    readonly failure: CloudflaredFailure,
    message: string
  ) {
    super(message)
    this.name = 'CloudflaredError'
  }
}

export interface CloudflaredAsset {
  readonly name: string
  /** macOS ships cloudflared inside a .tgz; the other platforms ship the program itself. */
  readonly archive: boolean
}

/** The release file for this computer, or null when Cloudflare does not build one for it. */
export function cloudflaredAsset(platform: NodeJS.Platform, arch: string): CloudflaredAsset | null {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    return { name: `cloudflared-darwin-${arch === 'x64' ? 'amd64' : 'arm64'}.tgz`, archive: true }
  }
  if (platform === 'win32' && arch === 'x64') return { name: 'cloudflared-windows-amd64.exe', archive: false }
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) {
    return { name: `cloudflared-linux-${arch === 'x64' ? 'amd64' : 'arm64'}`, archive: false }
  }
  return null
}

/** The program's file name on `platform`. */
export function cloudflaredProgramName(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
}

/**
 * One file out of a ustar archive.
 *
 * A tar is 512-byte headers with 512-byte-padded contents; the name may be split across the
 * `prefix` field. Only regular files are considered, and only a path whose last segment is `name`,
 * so a member called `./cloudflared` (which is what Cloudflare's archive holds) is found without
 * accepting `some/other/cloudflared`.
 */
export function tarMember(tar: Buffer, name: string): Buffer | null {
  let at = 0
  while (at + 512 <= tar.length) {
    const header = tar.subarray(at, at + 512)
    if (header.every((byte) => byte === 0)) return null
    const field = (start: number, length: number): string =>
      header
        .subarray(start, start + length)
        .toString('utf8')
        .replace(/\0.*$/s, '')
    const prefix = field(345, 155)
    const path = `${prefix === '' ? '' : `${prefix}/`}${field(0, 100)}`
    const size = Number.parseInt(field(124, 12).trim() || '0', 8)
    const type = field(156, 1)
    const start = at + 512
    if ((type === '0' || type === '') && path.replace(/^\.\//, '').split('/').pop() === name) {
      return tar.subarray(start, start + size)
    }
    at = start + Math.ceil(size / 512) * 512
  }
  return null
}

/** The quick link's address in a line of cloudflared's output, or null. */
export function quickTunnelUrl(line: string): string | null {
  return /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(line)?.[0] ?? null
}

/** cloudflared's line once one of its connections to Cloudflare is up. */
export const TUNNEL_CONNECTED_LINE = /Registered tunnel connection/i

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

interface InstalledRecord {
  version: string
  sha256: string
}

interface ReleaseAsset {
  name?: string
  digest?: string | null
  size?: number
  browser_download_url?: string
}

export interface CloudflaredInstallOptions {
  dir: string
  platform: NodeJS.Platform
  arch: string
  /** The app's fetch (Electron's `net.fetch`), so the user's proxy settings apply. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  /** The download's share done, 0-1. */
  progress(share: number): void
  /** Where to say why a download was refused. Never the token. */
  log?(line: string): void
}

/**
 * cloudflared in `dir`, fetched first if it is not there or is no longer the file that was checked;
 * returns its path.
 *
 * The record beside the program is what makes "already downloaded" mean "the exact bytes that passed
 * the checksum": a program replaced on disk is re-fetched, not run.
 */
export async function installCloudflared(options: CloudflaredInstallOptions): Promise<string> {
  const { dir, platform, arch } = options
  const path = join(dir, cloudflaredProgramName(platform))
  const record = join(dir, 'cloudflared.json')
  try {
    const kept = JSON.parse(readFileSync(record, 'utf8')) as Partial<InstalledRecord>
    if (typeof kept.sha256 === 'string' && sha256(readFileSync(path)) === kept.sha256) return path
  } catch {
    // Not there yet, or not the file that was checked: fetched again below.
  }

  const asset = cloudflaredAsset(platform, arch)
  if (asset === null) {
    throw new CloudflaredError('unsupported', `no cloudflared release for ${platform} ${arch}`)
  }
  const release = await fetchRelease(options.fetch)
  const found = release.assets?.find((candidate) => candidate.name === asset.name)
  if (found?.browser_download_url === undefined) {
    throw new CloudflaredError('unsupported', `${asset.name} is not in the latest release`)
  }
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(found.digest ?? '')?.[1]?.toLowerCase()
  if (digest === undefined) {
    throw new CloudflaredError('unverified', `${asset.name} has no sha256 digest`)
  }

  const bytes = await download(options.fetch, found.browser_download_url, found.size, options.progress)
  if (sha256(bytes) !== digest) {
    throw new CloudflaredError('mismatch', `${asset.name} does not match its sha256 digest`)
  }
  const program = asset.archive ? tarMember(gunzipSync(bytes), 'cloudflared') : bytes
  if (program === null) {
    throw new CloudflaredError('mismatch', `${asset.name} has no cloudflared in it`)
  }

  mkdirSync(dir, { recursive: true })
  const partial = `${path}.download`
  writeFileSync(partial, program)
  chmodSync(partial, 0o755)
  // Windows will not rename over a running program; removing the old one first is also what makes
  // the replacement atomic enough that a crash leaves either the old file or the new one, never half.
  rmSync(path, { force: true })
  renameSync(partial, path)
  writeFileSync(record, JSON.stringify({ version: release.tag_name ?? '', sha256: sha256(program) }))
  options.log?.(`cloudflared ${release.tag_name ?? ''} verified (sha256 ${digest.slice(0, 12)}…)`)
  return path
}

async function fetchRelease(
  fetch: (url: string, init?: RequestInit) => Promise<Response>
): Promise<{ tag_name?: string; assets?: ReleaseAsset[] }> {
  const response = await fetch(CLOUDFLARED_RELEASES_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Aster' }
  }).catch((error: Error) => {
    throw new CloudflaredError('network', error.message)
  })
  if (!response.ok) throw new CloudflaredError('network', `GitHub answered ${response.status}`)
  return (await response.json()) as { tag_name?: string; assets?: ReleaseAsset[] }
}

/** A file's bytes, with the download's progress reported as it arrives. */
async function download(
  fetch: (url: string, init?: RequestInit) => Promise<Response>,
  url: string,
  expected: number | undefined,
  progress: (share: number) => void
): Promise<Buffer> {
  const response = await fetch(url, { headers: { 'User-Agent': 'Aster' } }).catch((error: Error) => {
    throw new CloudflaredError('network', error.message)
  })
  if (!response.ok || response.body === null) {
    throw new CloudflaredError('network', `the download answered ${response.status}`)
  }
  const total = Number(response.headers.get('content-length')) || expected || 0
  const chunks: Uint8Array[] = []
  let done = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done: ended, value } = await reader.read()
      if (ended) break
      chunks.push(value)
      done += value.length
      if (total > 0) progress(Math.min(1, done / total))
    }
  } catch (error) {
    throw new CloudflaredError('network', (error as Error).message)
  }
  return Buffer.concat(chunks)
}

/** What the tunnel runs: the quick link to a local port, or a named tunnel by its token. */
export type TunnelPlan = { kind: 'quick'; port: number } | { kind: 'named'; token: string }

export interface TunnelCommand {
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

/**
 * The exact command a plan turns into. Pulled out of `Tunnel` so the one thing that must be right
 * (the token is in the environment, not the arguments) can be asserted without spawning anything.
 */
export function tunnelCommand(plan: TunnelPlan, baseEnv: NodeJS.ProcessEnv = process.env): TunnelCommand {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value === 'string') env[key] = value
  }
  if (plan.kind === 'quick') {
    return { args: ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${plan.port}`], env }
  }
  env.TUNNEL_TOKEN = plan.token
  return { args: ['tunnel', '--no-autoupdate', 'run'], env }
}

/**
 * cloudflared running for remote access.
 *
 * Events: `url` once a quick link has its address, `connected` once a connection to Cloudflare is up,
 * `exit` when the process ends on its own (with its last error line, if it printed one).
 */
export class Tunnel extends EventEmitter<{ url: [string]; connected: []; exit: [string] }> {
  private child: ChildProcess | null = null
  private stopping = false

  /** Start `program` for `plan`; `log` receives the lines worth keeping (connections, errors). */
  start(program: string, plan: TunnelPlan, log: (line: string) => void): void {
    const command = tunnelCommand(plan)
    const child = spawn(program, [...command.args], {
      env: command.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child
    let lastError = ''
    let announced = false
    const read = (chunk: Buffer): void => {
      for (const raw of chunk.toString('utf8').split(/\r?\n/)) {
        const line = raw.trim()
        if (line === '') continue
        if (plan.kind === 'quick') {
          const url = quickTunnelUrl(line)
          if (url !== null) this.emit('url', url)
        }
        if (TUNNEL_CONNECTED_LINE.test(line)) {
          log(line)
          if (!announced) this.emit('connected')
          announced = true
        }
        if (/\bERR\b/.test(line)) {
          lastError = line.replace(/^\S+\s+ERR\s+/, '').trim()
          log(line)
        }
      }
    }
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    child.on('error', (error) => {
      lastError = error.message
    })
    child.on('close', (code) => {
      if (this.child === child) this.child = null
      if (!this.stopping) this.emit('exit', lastError || `cloudflared ended (${code ?? 'killed'})`)
    })
  }

  /** End it (turned off, quitting). No `exit` is emitted for a stop that was asked for. */
  stop(): void {
    this.stopping = true
    this.child?.kill()
    this.child = null
  }
}
