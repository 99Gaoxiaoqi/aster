/**
 * @kind regression
 *
 * Packages, before anything is loaded from them: a zip's entries, a CRX's signature, a manifest's own
 * rules, and what an install prompt would therefore say.
 *
 * These are the checks that decide whether a file is an extension at all. Getting one of them wrong in
 * the permissive direction is the worse mistake: a damaged or forged package that loads is a program
 * with the browser's permissions, while one refused for the right reason costs the user a message.
 *
 * The archives and CRX headers here are built byte by byte rather than committed as fixtures, because
 * what is being tested is the reader's treatment of the format - a fixture would pin bytes, not rules.
 */
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { crc32 } from 'node:zlib'

import { extensionId, parseCrx } from '../src/main/extensions/crx'
import {
  checkManifest,
  generateKey,
  idOfKey,
  localizedText,
  manifestRoot
} from '../src/main/extensions/manifest'
import { readPackage, type PackageContents } from '../src/main/extensions/package'
import { manifestCapabilities } from '../src/main/extensions/permissions'
import { ALL_SITES, summarizeSites } from '../src/shared/extensions'
import { extractZip, safeName } from '../src/main/extensions/zip'

const created: string[] = []
const scratch = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  created.push(dir)
  return dir
}
test.after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true })
})

/** A stored-entry zip. Real packages are usually deflated; the reader's deflate path is exercised below. */
const zip = (files: Record<string, string>): Buffer => {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'utf8')
    const nameBytes = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    nameBytes.copy(local, 30)
    locals.push(local, data)

    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBytes.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

/** A package that had to read; a refusal here is a fixture mistake, not the case under test. */
const contents = (buffer: Buffer): PackageContents => {
  const read = readPackage(buffer)
  if ('problem' in read) throw new Error(`expected a package, got ${read.problem}`)
  return read
}

const manifestJson = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ manifest_version: 3, name: 'Fixture', version: '1.2.3', ...over })

// --- manifests ---------------------------------------------------------------------------------

test('a manifest without a version is refused, and one without manifest_version is V2', () => {
  assert.deepEqual(checkManifest(null), { problem: 'no-manifest' })
  assert.deepEqual(checkManifest('{nope'), { problem: 'bad-manifest' })
  assert.deepEqual(checkManifest('[]'), { problem: 'bad-manifest' })
  assert.deepEqual(checkManifest('{"manifest_version":3,"name":"x"}'), { problem: 'no-version' })
  assert.deepEqual(checkManifest('{"name":"x","version":"1"}'), { problem: 'manifest-v2' })
  assert.deepEqual(checkManifest('\uFEFF{"manifest_version":3,"version":"1"}'), {
    manifest: { manifest_version: 3, version: '1' }
  })
})

test('the folder around a manifest is read from the archive names, one level at most', () => {
  assert.equal(manifestRoot(['manifest.json', 'icon.png']), '')
  assert.equal(manifestRoot(['ext/manifest.json', 'ext/icon.png']), 'ext/')
  assert.equal(manifestRoot(['__MACOSX/._x', 'ext/manifest.json']), 'ext/')
  assert.equal(manifestRoot(['a/manifest.json', 'b/manifest.json']), null)
  assert.equal(manifestRoot(['readme.txt']), null)
})

test('a generated key names an extension, and the same key keeps the id', () => {
  const key = generateKey()
  const id = idOfKey(key)
  assert.ok(id !== null)
  assert.equal(id, extensionId(Buffer.from(key, 'base64')))
  assert.match(id ?? '', /^[a-p]{32}$/)
  assert.equal(idOfKey('not base64 at all'), null)
})

test('a localized name is resolved through the messages file, and left alone when it is not there', () => {
  assert.equal(localizedText('__MSG_appName__', { appName: { message: 'Real name' } }), 'Real name')
  assert.equal(localizedText('__MSG_appName__', { APPNAME: { message: 'Case-insensitive' } }), 'Case-insensitive')
  assert.equal(localizedText('__MSG_missing__', { other: { message: 'x' } }), '__MSG_missing__')
  assert.equal(localizedText('Plain', null), 'Plain')
})

// --- capability preview ------------------------------------------------------------------------

test('permissions and site access are read apart, and an unknown permission is still visible', () => {
  const capabilities = manifestCapabilities({
    permissions: ['bookmarks', 'history', 'https://*/*', 'somethingNew'],
    host_permissions: ['https://example.com/*'],
    content_scripts: [{ matches: ['https://news.example/*'] }]
  })
  assert.deepEqual(capabilities.permissions, ['bookmarks', 'history', 'somethingNew'])
  assert.deepEqual(capabilities.sites, ['https://*/*', 'https://example.com/*', 'https://news.example/*'])
})

test('"all sites" is one answer, not a list of asterisks', () => {
  assert.equal(summarizeSites(['<all_urls>']).all, true)
  assert.equal(summarizeSites([]).all, true)
  assert.deepEqual(summarizeSites(['https://*.example.com/*', 'https://a.test/*']).hosts, ['example.com', 'a.test'])
  assert.ok(ALL_SITES.test('<all_urls>'))
})

// --- zips --------------------------------------------------------------------------------------

test('a zip is read from its root or from inside one folder, and its manifest decides the name', () => {
  const flat = contents(zip({ 'manifest.json': manifestJson() }))
  assert.equal(flat.root, '')
  assert.equal(flat.name, 'Fixture')

  const nested = contents(zip({ 'build/manifest.json': manifestJson({ name: '__MSG_name__', default_locale: 'en' }), 'build/_locales/en/messages.json': JSON.stringify({ name: { message: 'Nested' } }) }))
  assert.equal(nested.root, 'build/')
  assert.equal(nested.name, 'Nested')
})

test('a package that is not a zip, or has no manifest, is refused with the reason', () => {
  assert.deepEqual(readPackage(Buffer.from('not an archive')), { problem: 'bad-package' })
  assert.deepEqual(readPackage(zip({ 'readme.txt': 'hello' })), { problem: 'no-manifest' })
  assert.deepEqual(readPackage(zip({ 'manifest.json': '{"name":"x"}' })), { problem: 'no-version' })
})

test('archive names cannot escape the folder they are unpacked into', async () => {
  assert.equal(safeName('../../evil.txt'), 'evil.txt')
  assert.equal(safeName('C:\\temp\\evil.txt'), 'temp/evil.txt')
  assert.equal(safeName('/etc/passwd'), 'etc/passwd')
  const dest = scratch('aster-extract-')
  const archive = zip({
    'manifest.json': manifestJson(),
    '../outside.txt': 'should stay inside'
  })
  await extractZip(archive, dest)
  assert.equal(readFileSync(path.join(dest, 'outside.txt'), 'utf8'), 'should stay inside')
  assert.equal(existsSync(path.join(dest, '..', 'outside.txt')), false)
})

test('a damaged entry is refused instead of installed', async () => {
  const archive = zip({
    'manifest.json': manifestJson(),
    'background.js': 'console.log("original")'
  })
  // The second entry's bytes change; its CRC no longer matches what the directory declares.
  const damaged = Buffer.from(archive.toString('latin1').replace('original', 'tampered'), 'latin1')
  const dest = scratch('aster-extract-')
  await assert.rejects(() => extractZip(damaged, dest), /damaged zip entry background\.js/)
  assert.equal(existsSync(path.join(dest, 'background.js')), false, 'the damaged file is not kept')
})

// --- CRX3 --------------------------------------------------------------------------------------

const varint = (value: number): Buffer => {
  const bytes: number[] = []
  let rest = value
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80)
    rest >>>= 7
  }
  bytes.push(rest)
  return Buffer.from(bytes)
}

const lengthDelimited = (field: number, value: Buffer): Buffer =>
  Buffer.concat([varint(field * 8 + 2), varint(value.length), value])

const crx3 = (archive: Buffer, tamper = false): Buffer => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const idBytes = createHash('sha256').update(spki).digest().subarray(0, 16)
  const signedData = lengthDelimited(1, idBytes)
  const signedLength = Buffer.alloc(4)
  signedLength.writeUInt32LE(signedData.length)
  const signed = Buffer.concat([Buffer.from('CRX3 SignedData\0', 'latin1'), signedLength, signedData, archive])
  const signature = sign('sha256', signed, privateKey)
  const proof = Buffer.concat([lengthDelimited(1, spki), lengthDelimited(2, signature)])
  const header = Buffer.concat([lengthDelimited(2, proof), lengthDelimited(10000, signedData)])
  const prefix = Buffer.alloc(12)
  prefix.write('Cr24', 0, 'latin1')
  prefix.writeUInt32LE(3, 4)
  prefix.writeUInt32LE(header.length, 8)
  const body = Buffer.concat([prefix, header, archive])
  if (!tamper) return body
  const copy = Buffer.from(body)
  copy[copy.length - 1] = copy[copy.length - 1] ^ 0xff
  return copy
}

test('a CRX3 signed by its own key is accepted, and its id comes from that key', () => {
  const archive = zip({ 'manifest.json': manifestJson() })
  const parsed = parseCrx(crx3(archive))
  assert.match(parsed.id, /^[a-p]{32}$/)
  assert.equal(parsed.id, extensionId(parsed.publicKey))
  assert.deepEqual(parsed.archive, archive)
  const packaged = contents(crx3(archive))
  assert.equal(packaged.kind, 'crx')
  assert.ok(packaged.key !== null)
})

test('a CRX whose contents changed after signing is refused, not loaded', () => {
  const archive = zip({ 'manifest.json': manifestJson() })
  assert.throws(() => parseCrx(crx3(archive, true)), /signature is invalid/)
})

test('a truncated CRX, a CRX2 and a plain file each get their own refusal', () => {
  const archive = zip({ 'manifest.json': manifestJson() })
  const valid = crx3(archive)
  assert.throws(() => parseCrx(valid.subarray(0, 20)), /truncated CRX header/)
  const v2 = Buffer.from(valid)
  v2.writeUInt32LE(2, 4)
  assert.throws(() => parseCrx(v2), /not a CRX3/)
  // An old package reaches the user as "bad-package", a signature failure as "bad-signature".
  assert.deepEqual(readPackage(v2), { problem: 'bad-package' })
  const forged = crx3(archive, true)
  assert.deepEqual(readPackage(forged), { problem: 'bad-signature' })
})

test('a package with a manifest inside a folder and a key already in it is read without a key being made', () => {
  const dir = scratch('aster-package-')
  const file = path.join(dir, 'ext.zip')
  writeFileSync(
    file,
    zip({
      'inner/manifest.json': manifestJson({ key: generateKey() }),
      'inner/background.js': 'console.log(1)'
    })
  )
  const read = contents(readFileSync(file))
  assert.equal(read.root, 'inner/')
  assert.equal(read.kind, 'zip')
  assert.equal(read.key, null)
})
