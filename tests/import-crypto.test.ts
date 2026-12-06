/**
 * @kind regression
 *
 * Chromium cookie cryptography, against fixture keys only: `v10`/`v11` AES-256-GCM decrypt, the schema-24
 * host digest, and the rule that `v20` is recognised and never attempted. A real profile's key never
 * enters this file, and no value printed by the test is one somebody typed into a browser.
 */
import assert from 'node:assert/strict'
import { createCipheriv, createHash } from 'node:crypto'
import test from 'node:test'

import {
  decryptGcmValue,
  encryptionVersion,
  isAppBound,
  parseEncryptedKey,
  stripHostDigest
} from '../src/main/import/chromium-crypto'

const KEY = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex')

const encrypt = (plain: Buffer, key = KEY, prefix = 'v10'): Buffer => {
  const nonce = Buffer.alloc(12, 7)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([Buffer.from(prefix, 'latin1'), nonce, ciphertext, cipher.getAuthTag()])
}

test('v10 and v11 values decrypt to the original bytes', () => {
  const plain = Buffer.from('session=abc123', 'utf8')
  assert.equal(decryptGcmValue(encrypt(plain), KEY).toString('utf8'), 'session=abc123')
  assert.equal(decryptGcmValue(encrypt(plain, KEY, 'v11'), KEY).toString('utf8'), 'session=abc123')
})

test('a tampered value fails authentication instead of returning plausible bytes', () => {
  const encrypted = encrypt(Buffer.from('secret'))
  encrypted[encrypted.length - 1] = (encrypted[encrypted.length - 1] ?? 0) ^ 0xff
  assert.throws(() => decryptGcmValue(encrypted, KEY))
})

test('v20 is app-bound: recognised, and never passed to the GCM decryptor', () => {
  const bound = Buffer.concat([Buffer.from('v20', 'latin1'), Buffer.alloc(40)])
  assert.equal(encryptionVersion(bound), 'v20')
  assert.equal(isAppBound(bound), true)
  assert.equal(isAppBound(encrypt(Buffer.from('x'))), false)
  assert.throws(() => decryptGcmValue(bound, KEY), /Unsupported encryption version "v20"/)
})

test('a value shorter than the three-byte prefix has no version', () => {
  assert.equal(encryptionVersion(Buffer.from('v1')), '')
})

test('Local State gives the DPAPI blob with its tag stripped', () => {
  const blob = Buffer.from('wrapped-key-bytes')
  const text = JSON.stringify({
    os_crypt: { encrypted_key: Buffer.concat([Buffer.from('DPAPI', 'latin1'), blob]).toString('base64') }
  })
  assert.deepEqual(parseEncryptedKey(text), blob)
  assert.throws(() => parseEncryptedKey('{"os_crypt":{}}'), /encrypted_key/)
  assert.throws(() => parseEncryptedKey('{"os_crypt":{"encrypted_key":"bm90LWRwYXBp"}}'), /DPAPI blob/)
})

test('the schema-24 host digest is verified before it is stripped', () => {
  const host = '.example.com'
  const plain = Buffer.from('cookie-value')
  const prefixed = Buffer.concat([createHash('sha256').update(host).digest(), plain])
  assert.deepEqual(stripHostDigest(prefixed, host), plain)
  assert.throws(() => stripHostDigest(Buffer.concat([Buffer.alloc(32), plain]), host), /host digest/)
})
