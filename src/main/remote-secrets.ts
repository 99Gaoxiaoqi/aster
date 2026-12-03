/**
 * The secret key and the tunnel token, kept apart from settings.json.
 *
 * The key is 32 random bytes, made here and shown nowhere except Settings' Show/Copy. Both secrets
 * live in one file under the app's data directory, sealed with Electron's safeStorage (the system
 * keychain) so a copy of the folder - a backup, a sync client, a support bundle - is not a copy of
 * the key. settings.json is never allowed to hold either: it is the file people edit and paste.
 *
 * The codec is injected rather than imported so the rules can be tested without Electron, and so
 * "this computer cannot encrypt" is an answer the caller handles (remote access refuses to turn on)
 * rather than an exception halfway through a write.
 */

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** A new key: 32 random bytes in the URL-safe alphabet, 43 characters, no padding. */
export function newRemoteKey(): string {
  return randomBytes(32).toString('base64url')
}

export interface RemoteSecrets {
  token?: string
  tunnelToken?: string
}

/** The sealing operation: Electron's safeStorage in the app, a stand-in in tests. */
export interface SecretCodec {
  /** Whether this computer can seal secrets at all. */
  available(): boolean
  seal(text: string): Buffer
  unseal(sealed: Buffer): string
}

/**
 * The two secrets on disk, read once and written through `save`.
 *
 * A file that cannot be opened is treated as "no secrets yet", not as an error: a keychain that
 * changed under the install is a reason to make a new key when remote access is next turned on, and
 * failing the whole app over it would be the wrong size of answer.
 */
export class RemoteSecretStore {
  private data: RemoteSecrets = {}
  private loaded = false

  constructor(
    private readonly file: string,
    private readonly codec: SecretCodec
  ) {}

  canEncrypt(): boolean {
    return this.codec.available()
  }

  /** Read the sealed file. Safe to call more than once; the file is read once. */
  load(): void {
    if (this.loaded) return
    this.loaded = true
    if (!this.codec.available() || !existsSync(this.file)) return
    try {
      const parsed: unknown = JSON.parse(this.codec.unseal(readFileSync(this.file)))
      if (parsed === null || typeof parsed !== 'object') return
      const source = parsed as Record<string, unknown>
      this.data = {
        ...(typeof source.token === 'string' && source.token !== '' ? { token: source.token } : {}),
        ...(typeof source.tunnelToken === 'string' && source.tunnelToken !== ''
          ? { tunnelToken: source.tunnelToken }
          : {})
      }
    } catch {
      // A sealed file this computer's keychain cannot open is no different from none: a new key is
      // made when remote access is turned on, and the old one is already useless.
      this.data = {}
    }
  }

  token(): string | null {
    this.load()
    return this.data.token ?? null
  }

  tunnelToken(): string | null {
    this.load()
    return this.data.tunnelToken ?? null
  }

  hasTunnelToken(): boolean {
    return this.tunnelToken() !== null
  }

  /** The key, made if there is none. Persisted before it is returned, so a shown key is a saved key. */
  ensureToken(): string {
    this.load()
    if (this.data.token !== undefined) return this.data.token
    const token = newRemoteKey()
    this.save({ ...this.data, token })
    return token
  }

  /** A new key: the old one is gone from disk before the call returns. */
  rotateToken(): string {
    this.load()
    const token = newRemoteKey()
    this.save({ ...this.data, token })
    return token
  }

  /** Save your own tunnel's token; '' forgets it. */
  setTunnelToken(token: string): void {
    this.load()
    const next: RemoteSecrets = { ...this.data }
    if (token === '') delete next.tunnelToken
    else next.tunnelToken = token
    this.save(next)
  }

  private save(next: RemoteSecrets): void {
    this.data = next
    if (next.token === undefined && next.tunnelToken === undefined) {
      rmSync(this.file, { force: true })
      return
    }
    if (!this.codec.available()) throw new Error('this computer cannot keep the key encrypted')
    mkdirSync(dirname(this.file), { recursive: true })
    const sealed = this.codec.seal(JSON.stringify(next))
    const partial = `${this.file}.download`
    writeFileSync(partial, sealed, { mode: 0o600 })
    // The same replace dance as the cloudflared download: a crash leaves the previous key file, not
    // half of a new one. Windows cannot rename over an existing file.
    rmSync(this.file, { force: true })
    renameSync(partial, this.file)
  }
}
