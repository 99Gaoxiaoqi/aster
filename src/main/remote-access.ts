/**
 * Remote access (Settings › Remote access): an agent on another computer drives this browser
 * through a Cloudflare tunnel and a secret key.
 *
 * Off until Settings turns it on, and then only in the one Profile chosen for it: the remote session
 * sees and drives that Profile's tabs and nothing else, and only web pages (remote-tools.ts). Who
 * connects, what they call, what is refused and what went wrong go to the audit log; the key never
 * does.
 *
 *   agent ──https──▶ Cloudflare ──▶ cloudflared ──▶ 127.0.0.1:<port>/mcp ──▶ remote-tools
 *
 * Three lifetimes are owned here rather than by the UI, because each one must end even when the
 * settings surface is closed:
 *
 *   The cloudflared child. Aster starts it and kills it on Stop, on quit, and when the tunnel
 *   settings change. A tunnel left running after the window closes is a hole with nobody watching.
 *
 *   The MCP server. Its port is kept from one start to the next so a saved local address keeps
 *   working, and a taken port falls back to any free one.
 *
 *   The unused timer. 24 hours without an authenticated request turns remote access off, which also
 *   stops the tunnel; a session that was open when that happens is ended with it.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Profile } from '../shared/profiles'
import {
  DEFAULT_REMOTE_AUTO_OFF,
  NEW_REMOTE_PROFILE,
  REMOTE_AUTO_OFF,
  REMOTE_TUNNELS,
  cleanHostname,
  keyInfo,
  noteKeyUse,
  type NewRemoteKey,
  type RemoteKey,
  type RemoteState,
  type RemoteTunnel,
  tunnelTokenFrom
} from '../shared/remote'
import type { Settings } from '../shared/types'
import type { RemoteAuditEvent, RemoteAuditInput } from './audit-log'
import { CloudflaredError, Tunnel, installCloudflared, type TunnelPlan } from './cloudflared'
import { RemoteServer } from './remote-server'
import { createRemoteTools, type RemoteBrowser, type RemoteToolSession } from './remote-tools'
import type { RemoteSecretStore } from './remote-secrets'

/** The settings enough of the store that remote access controls. */
export interface RemoteSettingsHost {
  get(): Settings
  update(patch: RemoteSettingsPatch): void
}

/** The settings keys remote access owns; the store's general patch type is wider than this. */
export interface RemoteSettingsPatch {
  remoteAccess?: boolean
  remoteProfileId?: string
  remoteOwnProfileId?: string
  remoteTunnel?: RemoteTunnel
  remoteHostname?: string
  remoteAutoOffHours?: number
}

export interface RemoteAccessHost {
  /** Where the tunnel binary, the sealed secrets and the kept port live. */
  dir: string
  settings: RemoteSettingsHost
  profiles: {
    has(id: string): boolean
    create(name: string): Profile | null
  }
  browser: RemoteBrowser
  /** The visual layer hears about an outside client's calls on a tab. */
  activity?(event: { phase: 'start' | 'end'; tool: string; tabId: number; ok: boolean }): void
  secrets: RemoteSecretStore
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  platform: NodeJS.Platform
  arch: string
  audit(input: RemoteAuditInput): void
  /** The settings changed; Settings re-reads them. */
  settingsChanged?(): void
  clock?: () => number
  log?(line: string): void
}

interface Kept {
  port: number
  lastUsed: number
}

interface LiveState {
  status: RemoteState['status']
  step: RemoteState['step']
  progress: number | null
  error: string | null
  publicUrl: string | null
}

/** How often the unused timer looks. */
const IDLE_CHECK_MS = 60_000
/** The tunnel's longest wait to connect. */
const CONNECT_MS = 60_000
/** `lastUsed` is written at most this often. */
const USED_WRITE_MS = 60_000

/** Whether remote access has been unused for `hours` (0: never). Pure, so the clock can be moved. */
export function idleExpired(lastUsed: number, now: number, hours: number): boolean {
  return hours > 0 && now - lastUsed >= hours * 3_600_000
}

/** The stored automatic-off interval, or the default when a hand-edited file names one we do not offer. */
const autoOffHoursOf = (settings: Settings): number =>
  (REMOTE_AUTO_OFF as readonly number[]).includes(settings.remoteAutoOffHours)
    ? settings.remoteAutoOffHours
    : DEFAULT_REMOTE_AUTO_OFF

export class RemoteAccess {
  private readonly host: RemoteAccessHost
  private readonly keptPath: string
  private readonly clock: () => number
  private kept: Kept
  private server: RemoteServer | null = null
  private tunnel: Tunnel | null = null
  private connectTimer: NodeJS.Timeout | null = null
  private idleTimer: NodeJS.Timeout | null = null
  /** Each start's number: what an earlier one finds after waiting is no longer its to do. */
  private run = 0
  private ready = false
  private live: LiveState = {
    status: 'off',
    step: null,
    progress: null,
    error: null,
    publicUrl: null
  }
  private lastWritten = 0
  private lastKeysWritten = 0
  /** A key id whose new address has not been acknowledged ("It's me") yet. */
  private readonly newIps = new Map<string, string>()
  private readonly notes = new Map<string, { close(): void }>()

  constructor(host: RemoteAccessHost) {
    this.host = host
    this.clock = host.clock ?? Date.now
    mkdirSync(host.dir, { recursive: true })
    this.keptPath = join(host.dir, 'state.json')
    this.kept = this.readKept()
  }

  private get settings(): Settings {
    return this.host.settings.get()
  }

  private log(event: RemoteAuditInput, line: string): void {
    this.host.audit(event)
    this.host.log?.(line)
  }

  state(): RemoteState {
    const settings = this.settings
    const port = this.server?.port ?? null
    return {
      enabled: settings.remoteAccess,
      ...this.live,
      profileId: this.existing(settings.remoteProfileId),
      ownProfileId: this.existing(settings.remoteOwnProfileId),
      tunnel: settings.remoteTunnel,
      hostname: settings.remoteHostname,
      hasTunnelToken: this.host.secrets.tunnelToken() !== null,
      localUrl: port === null ? null : `http://127.0.0.1:${port}`,
      autoOffHours: autoOffHoursOf(settings),
      sessions: this.server?.size ?? 0,
      keys: this.host.secrets.keys().map((key) => keyInfo(key, this.newIps.get(key.id) ?? null)),
      canEncrypt: this.host.secrets.canEncrypt()
    }
  }

  /** A profile id kept in the settings, if that Profile is still there. */
  private existing(id: string): string | null {
    return id !== '' && this.host.profiles.has(id) ? id : null
  }

  /** Owners that must survive a chat deletion: a live remote session is not a chat. */
  liveTabOwners(): string[] {
    return this.server?.liveOwners() ?? []
  }

  /** The first key, for Settings' Show and Copy (only while remote access is on). */
  token(): string | null {
    return this.settings.remoteAccess ? this.host.secrets.token() : null
  }

  /** One key's secret, by id (only while remote access is on). */
  keyToken(id: string): string | null {
    return this.settings.remoteAccess ? this.host.secrets.keyToken(id) : null
  }

  /** Remote access starts if it was on, unless it was left unused too long. */
  start(): void {
    this.ready = true
    this.idleTimer = setInterval(() => this.enforceIdle(), IDLE_CHECK_MS)
    this.idleTimer.unref()
    void this.resume().catch((error: unknown) => {
      this.host.log?.(`remote access could not resume: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  /** On again as it was, unless its Profile or key is gone or it was unused too long. */
  private async resume(): Promise<void> {
    if (!this.settings.remoteAccess) return
    if (this.state().profileId === null || this.host.secrets.token() === null) {
      await this.turnOff('turned off: its Profile or key is gone')
      return
    }
    if (this.enforceIdle()) return
    await this.begin()
  }

  /** Turn it on in a Profile (NEW_REMOTE_PROFILE: one made for it). */
  async turnOn(choice: string): Promise<RemoteState> {
    if (this.settings.remoteAccess) return this.setProfile(choice)
    if (!this.host.secrets.canEncrypt()) {
      throw new Error('这台电脑无法安全保存密钥，远程访问不能开启。')
    }
    const profileId = this.profileFor(choice)
    this.host.secrets.ensureToken()
    this.markUsed(true)
    this.update({ remoteAccess: true, remoteProfileId: profileId })
    this.log({ event: 'enabled', detail: `Profile ${profileId}` }, `remote access turned on (Profile ${profileId})`)
    await this.begin()
    return this.state()
  }

  async turnOff(why = 'turned off'): Promise<RemoteState> {
    const was = this.settings.remoteAccess
    this.update({ remoteAccess: false })
    await this.end()
    if (was) this.log({ event: 'disabled', detail: why }, `remote access ${why}`)
    return this.state()
  }

  /** Another Profile: every remote session ends, because it was driving the other one. */
  async setProfile(choice: string): Promise<RemoteState> {
    const profileId = this.profileFor(choice)
    if (profileId === this.settings.remoteProfileId) return this.state()
    this.update({ remoteProfileId: profileId })
    await this.server?.closeSessions()
    this.log({ event: 'profile-changed', detail: `Profile ${profileId}` }, `remote access Profile changed to ${profileId}: remote sessions ended`)
    this.changed()
    return this.state()
  }

  /** A new key for another device, named (or "密钥 N"): its secret given to Settings this once. */
  async addKey(name: unknown): Promise<NewRemoteKey> {
    if (!this.host.secrets.canEncrypt()) {
      throw new Error('这台电脑无法安全保存密钥，不能添加密钥。')
    }
    const key = this.host.secrets.createKey(name, this.clock())
    this.log({ event: 'key-created', detail: `key "${key.name}"` }, `remote key "${key.name}" added`)
    this.changed()
    return { state: this.state(), id: key.id, token: key.token }
  }

  /** One key revoked: it stops working at once and only the sessions it opened end. */
  async revokeKey(id: unknown): Promise<RemoteState> {
    const key = typeof id === 'string' ? this.host.secrets.revokeKey(id) : null
    if (key === null) return this.state()
    this.newIps.delete(key.id)
    this.notes.get(key.id)?.close()
    this.notes.delete(key.id)
    const ended = this.server?.sizeOf(key.id) ?? 0
    await this.server?.closeSessions(key.id)
    this.log(
      { event: 'key-revoked', detail: `key "${key.name}" (${ended} session(s) ended)` },
      `remote key "${key.name}" revoked (${ended} session(s) ended)`
    )
    this.changed()
    return this.state()
  }

  /** Rename one key; an empty name leaves it as it was. */
  async renameKey(id: unknown, name: unknown): Promise<RemoteState> {
    const renamed = this.host.secrets.renameKey(String(id ?? ''), name)
    if (renamed !== null) {
      this.log({ event: 'key-renamed', detail: `key "${renamed.name}"` }, `remote key renamed to "${renamed.name}"`)
      this.changed()
    }
    return this.state()
  }

  /** A key's new address looked at ("It's me"): no longer shown as new. */
  dismissNewIp(id: unknown): RemoteState {
    if (typeof id === 'string' && this.newIps.delete(id)) {
      this.notes.get(id)?.close()
      this.notes.delete(id)
      this.changed()
    }
    return this.state()
  }

  /** A new key: every old one stops working, and everyone connected is let go. */
  async rotateKey(): Promise<RemoteState> {
    if (this.settings.remoteAccess && !this.host.secrets.canEncrypt()) {
      throw new Error('这台电脑无法安全保存密钥，密钥没有更换。')
    }
    for (const id of this.host.secrets.keys().map((key) => key.id)) {
      this.newIps.delete(id)
      this.notes.get(id)?.close()
      this.notes.delete(id)
    }
    this.host.secrets.rotateToken()
    await this.server?.closeSessions()
    this.log({ event: 'key-rotated' }, 'new remote key made: remote sessions ended')
    this.changed()
    return this.state()
  }

  async disconnectAll(): Promise<RemoteState> {
    await this.server?.closeSessions()
    this.log({ event: 'session-closed', detail: 'every remote session' }, 'every remote session disconnected')
    this.changed()
    return this.state()
  }

  /** How the link reaches this computer; a token given is saved sealed ('' forgets it). */
  async setTunnel(patch: { tunnel?: unknown; hostname?: unknown; token?: unknown }): Promise<RemoteState> {
    const next: RemoteSettingsPatch = {}
    if (typeof patch.tunnel === 'string' && (REMOTE_TUNNELS as readonly string[]).includes(patch.tunnel)) {
      next.remoteTunnel = patch.tunnel as RemoteTunnel
    }
    if (typeof patch.hostname === 'string') next.remoteHostname = cleanHostname(patch.hostname)
    if (typeof patch.token === 'string') {
      const token = tunnelTokenFrom(patch.token)
      if (token === null) throw new Error('这不是一个隧道 token。')
      this.host.secrets.setTunnelToken(token)
    }
    this.update(next)
    if (this.settings.remoteAccess && this.server !== null) {
      this.stopTunnel()
      void this.connect(++this.run).catch((error: unknown) => {
        this.host.log?.(`remote link could not restart: ${error instanceof Error ? error.message : String(error)}`)
      })
    }
    this.changed()
    return this.state()
  }

  setAutoOff(hours: unknown): RemoteState {
    const value = (REMOTE_AUTO_OFF as readonly unknown[]).includes(hours) ? (hours as number) : DEFAULT_REMOTE_AUTO_OFF
    this.update({ remoteAutoOffHours: value })
    this.markUsed(true)
    this.changed()
    return this.state()
  }

  /** Try the link again after it failed. */
  async retry(): Promise<RemoteState> {
    if (this.settings.remoteAccess) await this.begin()
    return this.state()
  }

  /** The profiles changed: its Profile removed turns it off. */
  profilesChanged(): void {
    const id = this.settings.remoteProfileId
    if (this.settings.remoteAccess && id !== '' && !this.host.profiles.has(id)) {
      void this.turnOff('turned off: its Profile was removed').catch((error: unknown) => {
        this.host.log?.(`could not turn remote access off: ${error instanceof Error ? error.message : String(error)}`)
      })
    } else {
      this.changed()
    }
  }

  /** Quitting: the sessions end, cloudflared and the server stop. */
  async close(): Promise<void> {
    if (this.idleTimer !== null) clearInterval(this.idleTimer)
    this.idleTimer = null
    this.ready = false
    for (const note of this.notes.values()) note.close()
    this.notes.clear()
    await this.end()
  }

  /** Unused too long (Settings' Turn off after): off. True if it turned off. */
  enforceIdle(): boolean {
    const hours = autoOffHoursOf(this.settings)
    if (!this.settings.remoteAccess || !idleExpired(this.kept.lastUsed, this.clock(), hours)) return false
    this.log({ event: 'idle-timeout', detail: `${hours} h unused` }, `remote access turned off after ${hours} h unused`)
    void this.turnOff(`turned off after ${hours} h unused`).catch((error: unknown) => {
      this.host.log?.(`could not turn remote access off: ${error instanceof Error ? error.message : String(error)}`)
    })
    return true
  }

  /** A request with the key came (or the clock starts again): written now and then. */
  private markUsed(now: boolean): void {
    this.kept.lastUsed = this.clock()
    if (now || this.kept.lastUsed - this.lastWritten > USED_WRITE_MS) this.writeKept(this.kept)
  }

  /** The server up (if it is not), then the tunnel. */
  private async begin(): Promise<void> {
    // Before `start()` there is no BrowserMCP equivalent yet; remember the request so resume follows.
    if (!this.ready) {
      this.set({ status: 'starting', step: 'connect', error: null })
      return
    }
    const run = ++this.run
    this.stopTunnel()
    this.set({ status: 'starting', step: 'connect', progress: null, error: null, publicUrl: null })
    try {
      if (this.server === null) {
        const server = new RemoteServer({
          keys: () => (this.settings.remoteAccess ? this.host.secrets.keys() : []),
          // A browser page is never an agent. Empty by default: only MCP clients reach the port.
          allowedOrigins: () => [],
          open: (client, sessionId, keyId) => this.openSession(client, sessionId, keyId),
          log: (text) => this.serverLog(text),
          used: (keyId, ip) => {
            this.markUsed(false)
            this.keyUsed(keyId, ip)
          },
          changed: () => this.changed(),
          ...(this.host.clock === undefined ? {} : { clock: this.host.clock })
        })
        const port = await server.listen(this.kept.port)
        if (run !== this.run || !this.settings.remoteAccess) {
          await server.close()
          return
        }
        this.server = server
        if (port !== this.kept.port) this.writeKept({ ...this.kept, port })
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.log({ event: 'error', detail: `server: ${detail}`, ok: false }, `could not start the remote server: ${detail}`)
      if (run === this.run) {
        this.set({ status: 'error', step: null, error: `无法启动远程访问：${detail}` })
      }
      return
    }
    void this.connect(run).catch((error: unknown) => {
      this.log(
        { event: 'error', detail: `link: ${error instanceof Error ? error.message : String(error)}`, ok: false },
        `remote link could not start: ${error instanceof Error ? error.message : String(error)}`
      )
    })
  }

  /** cloudflared fetched if need be, then started for the link chosen. */
  private async connect(run: number): Promise<void> {
    const port = this.server?.port
    if (port === null || port === undefined) return
    const settings = this.settings
    const tunnelToken = this.host.secrets.tunnelToken()
    if (settings.remoteTunnel === 'named' && (tunnelToken === null || settings.remoteHostname === '')) {
      this.set({ status: 'error', step: null, error: '请填入你自己隧道的 token 和公网主机名。' })
      return
    }
    this.set({ status: 'starting', step: 'download', progress: null, error: null, publicUrl: null })
    let program: string
    try {
      program = await installCloudflared({
        dir: this.host.dir,
        platform: this.host.platform,
        arch: this.host.arch,
        fetch: this.host.fetch,
        progress: (share) => {
          if (run === this.run) this.set({ progress: share })
        },
        log: (line) => this.host.log?.(line)
      })
    } catch (error) {
      if (run !== this.run) return
      const detail = error instanceof Error ? error.message : String(error)
      this.log({ event: 'error', detail: `cloudflared: ${detail}`, ok: false }, `cloudflared: ${detail}`)
      this.set({ status: 'error', step: null, progress: null, error: downloadProblem(error) })
      return
    }
    if (run !== this.run || !this.settings.remoteAccess) return
    this.set({ step: 'connect', progress: null })

    const tunnel = new Tunnel()
    this.tunnel = tunnel
    const named = settings.remoteTunnel === 'named'
    let publicUrl: string | null = named ? `https://${settings.remoteHostname}` : null
    let connected = false
    const settle = (): void => {
      if (this.tunnel !== tunnel || publicUrl === null || !connected || this.live.publicUrl === publicUrl) return
      this.clearConnectTimer()
      this.log({ event: 'tunnel-started', detail: publicUrl }, `remote link up: ${publicUrl}`)
      this.set({ status: 'on', step: null, publicUrl })
    }
    tunnel.on('url', (url) => {
      publicUrl = url
      settle()
    })
    tunnel.on('connected', () => {
      connected = true
      settle()
    })
    tunnel.on('exit', (why) => {
      if (this.tunnel !== tunnel) return
      this.tunnel = null
      this.clearConnectTimer()
      this.log({ event: 'tunnel-stopped', detail: why, ok: false }, `cloudflared stopped: ${why}`)
      this.set({ status: 'error', step: null, publicUrl: null, error: `链接已断开：${why}` })
    })
    const plan: TunnelPlan = named ? { kind: 'named', token: tunnelToken ?? '' } : { kind: 'quick', port }
    tunnel.start(program, plan, (line) => this.host.log?.(line))
    this.connectTimer = setTimeout(() => {
      if (this.tunnel !== tunnel || this.live.status === 'on') return
      this.stopTunnel()
      this.log({ event: 'error', detail: 'tunnel connect timeout', ok: false }, 'the remote link did not connect within a minute')
      this.set({ status: 'error', step: null, error: '链接一分钟内没有连上。检查网络后重试。' })
    }, CONNECT_MS)
    this.connectTimer.unref()
  }

  /** Off: the tunnel stopped, every session ended, the server closed. */
  private async end(): Promise<void> {
    this.run += 1
    this.stopTunnel()
    const server = this.server
    this.server = null
    this.set({ status: 'off', step: null, progress: null, error: null, publicUrl: null })
    await server?.close()
    this.changed()
  }

  /**
   * A request with key `keyId` from `ip`: when and where it was used, kept. From an address it was
   * never used from (its first use too): main.log and a notification, once per address.
   */
  private keyUsed(keyId: string, ip: string): void {
    const before = this.host.secrets.keys().find((key) => key.id === keyId)
    if (before === undefined) return
    const now = this.clock()
    const { key, isNew } = noteKeyUse(before, ip, now)
    const due = isNew || now - this.lastKeysWritten > USED_WRITE_MS
    this.host.secrets.updateKey(key, due)
    if (due) this.lastKeysWritten = now
    if (!isNew) {
      if (before.lastIp !== ip) this.changed()
      return
    }
    this.log(
      { event: 'new-ip', detail: `key "${key.name}" from ${ip}` },
      `remote key "${key.name}" used from a new address: ${ip}`
    )
    this.newIps.set(key.id, ip)
    this.notifyNewIp(key, ip)
    this.changed()
  }

  /** "<key> connected from <ip>": a system notification; clicking it refreshes the settings surface. */
  private notifyNewIp(key: RemoteKey, ip: string): void {
    try {
      const electron = require('electron') as typeof import('electron')
      const Notification = electron?.Notification
      if (typeof Notification !== 'function' || !Notification.isSupported()) return
      this.notes.get(key.id)?.close()
      const note = new Notification({
        title: `远程访问密钥「${key.name}」从新地址 ${ip} 连入`,
        body: '这个密钥从未从这个地址用过。如果不是你，请立即吊销它。'
      })
      note.on('click', () => this.host.settingsChanged?.())
      note.on('close', () => {
        if (this.notes.get(key.id) === note) this.notes.delete(key.id)
      })
      this.notes.set(key.id, note)
      note.show()
    } catch {
      // Outside Electron (tests) there is no Notification; the log line and the new-IP mark remain.
    }
  }

  /** A remote session: the chosen Profile's tabs, through the allowlist. */
  private openSession(client: string, sessionId: string, keyId: string): RemoteToolSession {
    const profileId = this.state().profileId
    if (profileId === null) throw new Error('remote access has no Profile')
    const key = this.host.secrets.keys().find((entry) => entry.id === keyId)
    this.host.log?.(`${client} is connecting with key "${key?.name ?? '?'}"`)
    return createRemoteTools({
      profileId,
      caller: `external:${sessionId}`,
      browser: this.host.browser,
      onClose: () => this.host.browser.releaseOwner?.(`external:${sessionId}`),
      ...(this.host.activity === undefined ? {} : { activity: this.host.activity }),
      log: ({ tool, ok, reason }) =>
        this.host.audit({
          event: ok ? 'tool-call' : 'tool-refused',
          detail: reason === undefined ? tool : `${tool}: ${reason}`,
          client,
          ok
        })
    })
  }

  /** The server's own lines, classified so the audit log reads as events rather than prose. */
  private serverLog(text: string): void {
    const event: RemoteAuditEvent =
      text.startsWith('a request without the right key')
        ? 'auth-failed'
        : text.startsWith('refused a request from a web page')
          ? 'origin-refused'
          : text.startsWith('refused ')
            ? 'tool-refused'
            : text.includes('connected (session')
              ? 'session-opened'
              : text.includes('disconnected')
                ? 'session-closed'
                : 'error'
    this.host.audit({ event, detail: text, ok: event === 'session-opened' || event === 'session-closed' })
    this.host.log?.(text)
  }

  /** NEW_REMOTE_PROFILE made (empty, signed in nowhere), or a Profile that is there. */
  private profileFor(choice: string): string {
    if (choice === NEW_REMOTE_PROFILE) {
      const profile = this.host.profiles.create('远程访问')
      if (profile === null) throw new Error('配置文件数量已满，无法为远程访问新建配置文件。')
      this.update({ remoteOwnProfileId: profile.id })
      return profile.id
    }
    if (!this.host.profiles.has(choice)) throw new Error('请为远程访问选择一个配置文件。')
    return choice
  }

  private stopTunnel(): void {
    this.clearConnectTimer()
    this.tunnel?.stop()
    this.tunnel = null
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) clearTimeout(this.connectTimer)
    this.connectTimer = null
  }

  private set(patch: Partial<LiveState>): void {
    this.live = { ...this.live, ...patch }
    this.changed()
  }

  private changed(): void {
    this.host.settingsChanged?.()
  }

  private update(patch: RemoteSettingsPatch): void {
    if (Object.keys(patch).length === 0) return
    this.host.settings.update(patch)
    this.host.settingsChanged?.()
  }

  private readKept(): Kept {
    try {
      const kept = JSON.parse(readFileSync(this.keptPath, 'utf8')) as Partial<Kept>
      return {
        port: typeof kept.port === 'number' && Number.isInteger(kept.port) ? kept.port : 0,
        lastUsed: typeof kept.lastUsed === 'number' ? kept.lastUsed : this.clock()
      }
    } catch {
      return { port: 0, lastUsed: this.clock() }
    }
  }

  private writeKept(next: Kept): void {
    this.kept = next
    this.lastWritten = this.clock()
    try {
      writeFileSync(this.keptPath, JSON.stringify(next))
    } catch (error) {
      this.host.log?.(`could not save remote access state: ${(error as Error).message}`)
    }
  }
}

/** Why cloudflared could not be had, in the UI's language. */
function downloadProblem(error: unknown): string {
  const failure = error instanceof CloudflaredError ? error.failure : 'network'
  if (failure === 'unsupported') return '这台电脑没有可用的 Cloudflare 隧道程序。'
  if (failure === 'unverified' || failure === 'mismatch') return 'Cloudflare 隧道下载没有通过校验，已拒绝使用。'
  return `无法下载 Cloudflare 隧道：${error instanceof Error ? error.message : String(error)}`
}
