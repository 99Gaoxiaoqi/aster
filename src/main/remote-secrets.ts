/**
 * The per-device keys and the tunnel token, kept apart from settings.json.
 *
 * Each key is 32 random bytes, made here and shown nowhere except Settings' Show/Copy. All of them
 * and the tunnel token live in one file under the app's data directory, sealed with Electron's
 * safeStorage (the system keychain) so a copy of the folder - a backup, a sync client, a support
 * bundle - is not a copy of a key. settings.json is never allowed to hold any: it is the file
 * people edit and paste.
 *
 * A file made before keys were per device holds one `token`; it is read as the first named key so
 * agents already set up keep working, and is written back in the new shape on the first save.
 *
 * The codec is injected rather than imported so the rules can be tested without Electron, and so
 * "this computer cannot encrypt" is an answer the caller handles (remote access refuses to turn on)
 * rather than an exception halfway through a write.
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import {
  cleanKeyName,
  defaultKeyName,
  keysFrom,
  makeKey,
  type RemoteKey
} from '../shared/remote'

/** A new key: 32 random bytes in the URL-safe alphabet, 43 characters, no padding. */
export function newRemoteKey(): string {
  return randomBytes(32).toString('base64url')
}

export interface RemoteSecrets {
  keys: RemoteKey[]
  tunnelToken?: string
}

/** The sealing operation: Electron's safeStorage in the app, a stand-in in tests. */
export interface SecretCodec {
  /** Whether this computer can seal secrets at all. */
  available(): boolean
  seal(text: string): Buffer
  unseal(sealed: Buffer): string
}

const keyName = (n: number): string => `密钥 ${n}`

/**
 * The secrets on disk, read once and written through `save`.
 *
 * A file that cannot be opened is treated as "no secrets yet", not as an error: a keychain that
 * changed under the install is a reason to make a new key when remote access is next turned on, and
 * failing the whole app over it would be the wrong size of answer.
 */
export class RemoteSecretStore {
  private data: RemoteSecrets = { keys: [] }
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
      const keys = keysFrom(source, { id: randomUUID(), name: keyName(1), now: Date.now() })
      this.data = {
        keys,
        ...(typeof source.tunnelToken === 'string' && source.tunnelToken !== ''
          ? { tunnelToken: source.tunnelToken }
          : {})
      }
      // Before keys were per device, the file held one `token`. Write it back as the first named key
      // now, so the next save does not have to remember which shape it read.
      if (!Array.isArray(source.keys) && keys.length > 0) this.save(this.data)
    } catch {
      // A sealed file this computer's keychain cannot open is no different from none: a new key is
      // made when remote access is turned on, and the old one is already useless.
      this.data = { keys: [] }
    }
  }

  /** Every key, oldest first. Secrets are in here; callers outside main must use `keyInfo`. */
  keys(): RemoteKey[] {
    this.load()
    return this.data.keys
  }

  /** The first key's secret (Settings' Show/Copy and the compatibility path). */
  token(): string | null {
    return this.keys()[0]?.token ?? null
  }

  /** One key's secret, by id. */
  keyToken(id: string): string | null {
    return this.keys().find((key) => key.id === id)?.token ?? null
  }

  tunnelToken(): string | null {
    this.load()
    return this.data.tunnelToken ?? null
  }

  hasTunnelToken(): boolean {
    return this.tunnelToken() !== null
  }

  /** The first key, made if there is none. Persisted before it is returned, so a shown key is a saved key. */
  ensureToken(): string {
    this.load()
    const existing = this.data.keys[0]
    if (existing !== undefined) return existing.token
    const token = newRemoteKey()
    this.save({
      ...this.data,
      keys: [makeKey({ id: randomUUID(), name: defaultKeyName([], keyName), token, now: Date.now() })]
    })
    return token
  }

  /** A new key: the old ones are gone from disk before the call returns. */
  rotateToken(): string {
    this.load()
    const token = newRemoteKey()
    const first = this.data.keys[0]
    const key = makeKey({
      id: randomUUID(),
      name: first?.name ?? defaultKeyName([], keyName),
      token,
      now: Date.now()
    })
    this.save({ ...this.data, keys: [key] })
    return token
  }

  /** Another device's key, named (or "密钥 N"). */
  createKey(name: unknown, now: number = Date.now()): RemoteKey {
    this.load()
    const key = makeKey({
      id: randomUUID(),
      name: cleanKeyName(name) || defaultKeyName(this.data.keys, keyName),
      token: newRemoteKey(),
      now
    })
    this.save({ ...this.data, keys: [...this.data.keys, key] })
    return key
  }

  /** One key gone; the others stay. Returns the key that was removed, or null. */
  revokeKey(id: string): RemoteKey | null {
    this.load()
    const key = this.data.keys.find((entry) => entry.id === id)
    if (key === undefined) return null
    this.save({ ...this.data, keys: this.data.keys.filter((entry) => entry.id !== id) })
    return key
  }

  /** Rename one key; an empty name leaves it as it was. */
  renameKey(id: string, name: unknown): RemoteKey | null {
    this.load()
    const clean = cleanKeyName(name)
    if (clean === '') return null
    const existing = this.data.keys.find((entry) => entry.id === id)
    if (existing === undefined) return null
    const renamed = { ...existing, name: clean }
    this.save({ ...this.data, keys: this.data.keys.map((entry) => (entry.id === id ? renamed : entry)) })
    return renamed
  }

  /** Replace one key with the updated record (a use from a new address, a new last-used time). */
  updateKey(next: RemoteKey, persist = true): void {
    this.load()
    if (!this.data.keys.some((entry) => entry.id === next.id)) return
    const updated = { ...this.data, keys: this.data.keys.map((entry) => (entry.id === next.id ? next : entry)) }
    if (persist) this.save(updated)
    else this.data = updated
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
    if (next.keys.length === 0 && next.tunnelToken === undefined) {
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
