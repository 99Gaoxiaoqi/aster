/**
 * @kind regression
 *
 * Chromium cookie rows become DevTools' cookie parameters: host-only vs domain, SameSite, secure,
 * partition, priority and the two skip reasons a person can act on (expired, app-bound). The app-bound
 * case is tested by a decryptor that would throw if it were called, pinning "never attempted".
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  chromiumTimeToUnixSeconds,
  cookieIdentity,
  readCookieTable,
  siteOf,
  toCookieParam,
  type ChromiumCookieRow,
  type ImportedCookie
} from '../src/main/import/cookies'

const EPOCH_DELTA_US = 11_644_473_600_000_000n
const toChromium = (unixSeconds: number): bigint => BigInt(Math.round(unixSeconds * 1000)) * 1000n + EPOCH_DELTA_US

const row = (patch: Partial<ChromiumCookieRow> = {}): ChromiumCookieRow => ({
  host_key: '.example.com',
  name: 'sid',
  value: 'plain',
  encrypted_value: null,
  path: '/',
  expires_utc: 0n,
  is_secure: 1,
  is_httponly: 0,
  samesite: 1,
  has_expires: 0,
  priority: 1,
  source_scheme: 2,
  source_port: 443,
  top_frame_site_key: '',
  ...patch
})

const neverCalled = (): string | null => {
  throw new Error('the decryptor must not be called for an app-bound value')
}

test('a domain cookie keeps its domain, SameSite and HTTP-only flag', () => {
  const cookie = toCookieParam(row({ is_httponly: 1, samesite: 2 }), () => null)
  assert.notEqual(cookie, 'expired')
  assert.notEqual(cookie, 'app-bound')
  assert.notEqual(cookie, 'undecryptable')
  const value = cookie as ImportedCookie
  assert.equal(value.url, 'https://example.com/')
  assert.equal(value.domain, '.example.com')
  assert.equal(value.httpOnly, true)
  assert.equal(value.sameSite, 'Strict')
  assert.equal(value.priority, 'Medium')
  assert.equal(value.sourceScheme, 'Secure')
  assert.equal(value.partitionKey, undefined)
})

test('a host-only cookie omits domain, which __Host- cookies require', () => {
  const cookie = toCookieParam(row({ host_key: 'example.com' }), () => null) as ImportedCookie
  assert.equal(cookie.domain, undefined)
  assert.equal(cookie.url, 'https://example.com/')
})

test('SameSite=None without Secure is dropped rather than sent as an invalid cookie', () => {
  const cookie = toCookieParam(row({ samesite: 0, is_secure: 0, source_port: 80 }), () => null) as ImportedCookie
  assert.equal(cookie.sameSite, undefined)
  assert.equal(cookie.url, 'http://example.com/')
})

test('an expired cookie is skipped; a session cookie is not expired', () => {
  const past = Date.now() / 1000 - 60
  assert.equal(toCookieParam(row({ has_expires: 1, expires_utc: toChromium(past) }), () => null), 'expired')
  assert.notEqual(toCookieParam(row({ has_expires: 0, expires_utc: toChromium(past) }), () => null), 'expired')
})

test('a persistent cookie keeps its own expiry, converted from Chromium microseconds', () => {
  const when = Math.floor(Date.now() / 1000) + 3600
  const cookie = toCookieParam(row({ has_expires: 1, expires_utc: toChromium(when) }), () => null) as ImportedCookie
  assert.equal(Math.round(cookie.expires ?? 0), when)
  assert.ok(Math.abs(chromiumTimeToUnixSeconds(toChromium(when)) - when) < 0.002)
})

test('v20 is reported as app-bound without ever being decrypted', () => {
  const encrypted = Buffer.concat([Buffer.from('v20', 'latin1'), Buffer.alloc(32)])
  assert.equal(toCookieParam(row({ value: '', encrypted_value: encrypted }), neverCalled), 'app-bound')
})

test('an encrypted value that cannot be decrypted is its own reason', () => {
  const encrypted = Buffer.concat([Buffer.from('v10', 'latin1'), Buffer.alloc(32)])
  assert.equal(toCookieParam(row({ value: '', encrypted_value: encrypted }), () => null), 'undecryptable')
  const plain = toCookieParam(row({ value: '', encrypted_value: encrypted }), () => 'decrypted') as ImportedCookie
  assert.equal(plain.value, 'decrypted')
})

test('a partitioned cookie keeps its partition and its ancestor flag', () => {
  const cookie = toCookieParam(
    row({ top_frame_site_key: 'https://top.example', has_cross_site_ancestor: 1 }),
    () => null
  ) as ImportedCookie
  assert.deepEqual(cookie.partitionKey, {
    topLevelSite: 'https://top.example',
    hasCrossSiteAncestor: true
  })
})

test('a cookie identity includes the partition, so two partitions never collapse into one', () => {
  const first = toCookieParam(row({ top_frame_site_key: 'https://a.example' }), () => null) as ImportedCookie
  const second = toCookieParam(row({ top_frame_site_key: 'https://b.example' }), () => null) as ImportedCookie
  assert.notEqual(cookieIdentity(first), cookieIdentity(second))
  assert.equal(siteOf('.news.bbc.co.uk'), 'bbc.co.uk')
  assert.equal(siteOf('example.com'), 'example.com')
  assert.equal(siteOf('127.0.0.1'), '127.0.0.1')
})

const fakeDatabase = (rows: unknown[], columns: string[], version = '24') => ({
  prepare: (sql: string) => ({
    setReadBigInts: () => undefined,
    all: () => {
      if (sql.includes('meta')) return [{ value: version }]
      if (sql.includes('table_info')) return columns.map((name) => ({ name }))
      return rows
    }
  }),
  close: () => undefined
})

test('the read selects has_cross_site_ancestor only when the column exists, and keeps bigints', () => {
  const columns = ['host_key', 'name', 'value', 'encrypted_value', 'path', 'expires_utc']
  let selected = ''
  const db = fakeDatabase([], columns)
  const original = db.prepare
  db.prepare = (sql: string) => {
    if (sql.includes('FROM cookies')) selected = sql
    return original(sql)
  }
  assert.equal(readCookieTable(db).schema, 24)
  assert.doesNotMatch(selected, /has_cross_site_ancestor/)

  const withColumn = fakeDatabase([], [...columns, 'has_cross_site_ancestor'])
  readCookieTable(withColumn)
  assert.match(
    // A database whose rows are irrelevant here: the check is the statement's selected column.
    (() => {
      let text = ''
      const prepare = withColumn.prepare
      withColumn.prepare = (sql: string) => {
        if (sql.includes('FROM cookies')) text = sql
        return prepare(sql)
      }
      readCookieTable(withColumn)
      return text
    })(),
    /has_cross_site_ancestor/
  )
})
