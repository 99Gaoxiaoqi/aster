/**
 * Chromium's cookie encryption, as far as a different program can read it on Windows.
 *
 * The three-byte prefix names the scheme. `v10`/`v11` are AES-256-GCM under a key the browser keeps in
 * `Local State`, sealed to the current Windows user with DPAPI. `v20` (Chrome 127+) is app-bound: its key
 * is sealed to the browser through a SYSTEM-level service, and no other program can unwrap it without
 * SYSTEM elevation. That case is *recognised* and skipped - never attempted - because a failed attempt is
 * indistinguishable from a broken database, while "these are app-bound" is a fact the person can act on.
 *
 * Everything here is pure: a buffer in, a buffer or a named reason out. DPAPI itself lives in
 * `dpapi.ts` because it needs a process.
 */
import { createDecipheriv, createHash } from 'node:crypto'

const GCM_NONCE_LENGTH = 12
const GCM_TAG_LENGTH = 16
const DPAPI_TAG = Buffer.from('DPAPI', 'latin1')

/** The scheme prefix (`v10`, `v11`, `v20`), or '' for a value too short to have one. */
export const encryptionVersion = (encrypted: Buffer): string =>
  encrypted.length < 3 ? '' : encrypted.subarray(0, 3).toString('latin1')

/** Windows' app-bound encryption (Chrome 127+): undecryptable here by design. */
export const isAppBound = (encrypted: Buffer): boolean => encryptionVersion(encrypted) === 'v20'

/**
 * AES-256-GCM: `v10` (Windows) and `v11` (Linux's variant of the same layout) - a 12-byte nonce after the
 * prefix, the ciphertext, then the 16-byte authentication tag.
 *
 * Throws on any other prefix, including `v20`: the caller counts that case before calling, and a throw
 * here is a bug rather than a data problem.
 */
export const decryptGcmValue = (encrypted: Buffer, key: Buffer): Buffer => {
  const version = encryptionVersion(encrypted)
  if (version !== 'v10' && version !== 'v11') throw new Error(`Unsupported encryption version "${version}"`)
  if (encrypted.length < 3 + GCM_NONCE_LENGTH + GCM_TAG_LENGTH) throw new Error('Encrypted value is too short')
  const nonce = encrypted.subarray(3, 3 + GCM_NONCE_LENGTH)
  const tag = encrypted.subarray(encrypted.length - GCM_TAG_LENGTH)
  const ciphertext = encrypted.subarray(3 + GCM_NONCE_LENGTH, encrypted.length - GCM_TAG_LENGTH)
  const decipher = createDecipheriv('aes-256-gcm', key, nonce)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

/**
 * The browser's cookie key from its `Local State`: `os_crypt.encrypted_key` is base64, and the decoded
 * bytes begin with the five-byte "DPAPI" tag Chromium adds. Returns the DPAPI blob, tag stripped; the
 * caller unwraps that to the 32-byte AES key.
 */
export const parseEncryptedKey = (localState: string): Buffer => {
  const parsed: unknown = JSON.parse(localState)
  if (typeof parsed !== 'object' || parsed === null || !('os_crypt' in parsed)) {
    throw new Error('Local State has no os_crypt')
  }
  const osCrypt = parsed.os_crypt
  if (typeof osCrypt !== 'object' || osCrypt === null || !('encrypted_key' in osCrypt)) {
    throw new Error('Local State has no os_crypt.encrypted_key')
  }
  const encoded = osCrypt.encrypted_key
  if (typeof encoded !== 'string' || encoded === '') throw new Error('Local State has no os_crypt.encrypted_key')
  const blob = Buffer.from(encoded, 'base64')
  if (!blob.subarray(0, DPAPI_TAG.length).equals(DPAPI_TAG)) throw new Error('Encrypted key is not a DPAPI blob')
  return blob.subarray(DPAPI_TAG.length)
}

/**
 * Cookie schema 24 (Chrome 130) prefixes the plaintext with SHA-256(host_key) so a value cannot be moved
 * between hosts. Verified before stripping; a mismatch is a decryption failure, not something to ignore.
 */
export const stripHostDigest = (plaintext: Buffer, hostKey: string): Buffer => {
  const digest = createHash('sha256').update(hostKey).digest()
  if (plaintext.length < digest.length || !plaintext.subarray(0, digest.length).equals(digest)) {
    throw new Error('Invalid cookie host digest')
  }
  return plaintext.subarray(digest.length)
}
