/**
 * @kind regression
 *
 * Extension import is a copy of folders, so two properties matter more than the happy path: running it
 * twice must not unpack twice, and two imports at once must wait rather than copy over each other. The
 * LevelDB rule is tested too (a folder without the manifest its CURRENT names is torn and not kept).
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  extensionStorageFolders,
  installedExtensionDir,
  isNewerExtensionVersion,
  listSourceExtensions,
  planExtension,
  type SourceExtension
} from '../src/main/import/extensions'
import {
  importExtensionData,
  importExtensionFiles,
  singleFlight
} from '../src/main/import/extension-copy'
import type { SourceIo } from '../src/main/import/sources'

const ID = 'a'.repeat(32)

const realIo = (): SourceIo => ({
  exists: (path) => {
    try {
      statSync(path)
      return true
    } catch {
      return false
    }
  },
  readText: (path) => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  },
  readdir: (dir) => {
    try {
      return readdirSync(dir)
    } catch {
      return []
    }
  },
  mtime: (path) => {
    try {
      return statSync(path).mtimeMs
    } catch {
      return 0
    }
  }
})

const profileWithExtension = (
  root: string,
  options: { manifestVersion?: number; enabled?: boolean } = {}
): string => {
  const profile = join(root, 'Profile 1')
  mkdirSync(join(profile, 'Extensions', ID, '1.2.3_0'), { recursive: true })
  writeFileSync(
    join(profile, 'Extensions', ID, '1.2.3_0', 'manifest.json'),
    JSON.stringify({
      name: 'Reader',
      version: '1.2.3',
      manifest_version: options.manifestVersion ?? 3
    })
  )
  writeFileSync(
    join(profile, 'Preferences'),
    JSON.stringify({
      extensions: {
        settings: {
          [ID]: {
            location: 1,
            state: options.enabled === false ? 0 : 1,
            disable_reasons: options.enabled === false ? [1] : []
          },
          // Not a person's extension: a component install with a 32-char id too.
          ['b'.repeat(32)]: { location: 5, state: 1 }
        }
      }
    })
  )
  return profile
}

test('a store extension is listed with its manifest name, version and enabled state', () => {
  const root = mkdtempSync(join(tmpdir(), 'aster-import-ext-'))
  try {
    const profile = profileWithExtension(root)
    const list = listSourceExtensions(profile, realIo())
    assert.deepEqual(
      list.map((extension) => [extension.id, extension.name, extension.version, extension.manifestVersion]),
      [[ID, 'Reader', '1.2.3', 3]]
    )
    assert.equal(list[0]?.enabled, true)
    assert.equal(installedExtensionDir(profile, ID, realIo())?.version, '1.2.3')
    assert.equal(list[0]?.sourceFolder, join(profile, 'Extensions', ID, '1.2.3_0'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a turned-off extension is still listed, and an MV2 one is planned as MV2', () => {
  const root = mkdtempSync(join(tmpdir(), 'aster-import-ext-'))
  try {
    const profile = profileWithExtension(root, { manifestVersion: 2, enabled: false })
    const extension = listSourceExtensions(profile, realIo())[0] as SourceExtension
    assert.equal(extension.enabled, false)
    assert.equal(planExtension(extension, new Set()), 'mv2')
    assert.equal(planExtension(extension, new Set([ID])), 'already')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a newer source version is an update; the same or an older one is not', () => {
  assert.equal(isNewerExtensionVersion('1.2.4', '1.2.3'), true)
  assert.equal(isNewerExtensionVersion('1.10', '1.9'), true)
  assert.equal(isNewerExtensionVersion('1.2.3', '1.2.3'), false)
  assert.equal(isNewerExtensionVersion('1.2.2', '1.2.3'), false)
})

test('copying the same version twice unpacks once and says so', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aster-import-ext-'))
  try {
    const profile = profileWithExtension(root)
    const extensionsRoot = join(root, 'target')
    const first = await importExtensionFiles(join(profile, 'Extensions', ID, '1.2.3_0'), extensionsRoot, { id: ID, version: '1.2.3' })
    const second = await importExtensionFiles(join(profile, 'Extensions', ID, '1.2.3_0'), extensionsRoot, { id: ID, version: '1.2.3' })
    assert.equal(first, 'copied')
    assert.equal(second, 'present')
    assert.ok(realIo().exists(join(extensionsRoot, ID, '1.2.3_0', 'manifest.json')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('two concurrent copies of one extension share the work instead of racing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aster-import-ext-'))
  try {
    const profile = profileWithExtension(root)
    const extensionsRoot = join(root, 'target')
    const [first, second] = await Promise.all([
      importExtensionFiles(join(profile, 'Extensions', ID, '1.2.3_0'), extensionsRoot, { id: ID, version: '1.2.3' }),
      importExtensionFiles(join(profile, 'Extensions', ID, '1.2.3_0'), extensionsRoot, { id: ID, version: '1.2.3' })
    ])
    assert.deepEqual([first, second], ['copied', 'copied'])
    assert.ok(realIo().exists(join(extensionsRoot, ID, '1.2.3_0', 'manifest.json')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('singleFlight runs one body for concurrent callers and forgets it when done', async () => {
  const map = new Map<string, Promise<number>>()
  let calls = 0
  const gate = Promise.withResolvers<void>()
  const work = async (): Promise<number> => {
    calls += 1
    await gate.promise
    return 7
  }
  const first = singleFlight(map, 'k', work)
  const second = singleFlight(map, 'k', work)
  gate.resolve()
  assert.deepEqual(await Promise.all([first, second]), [7, 7])
  assert.equal(calls, 1)
  assert.equal(await singleFlight(map, 'k', work), 7)
  assert.equal(calls, 2)
})

test('an extension’s storage is brought before first run, and an existing copy is not replaced', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aster-import-ext-'))
  try {
    const profile = profileWithExtension(root)
    const local = join(profile, extensionStorageFolders(ID)[0] ?? '')
    mkdirSync(local, { recursive: true })
    writeFileSync(join(local, 'CURRENT'), 'MANIFEST-000001\n')
    writeFileSync(join(local, 'MANIFEST-000001'), 'fixture')
    writeFileSync(join(local, '000003.log'), 'settings')

    const storagePath = join(root, 'target-storage')
    assert.equal(await importExtensionData(profile, storagePath, ID), 'brought')
    const brought = join(storagePath, extensionStorageFolders(ID)[0] ?? '', '000003.log')
    assert.equal(readFileSync(brought, 'utf8'), 'settings')

    // The target's own data wins: a second import does not write the source over it.
    writeFileSync(brought, 'changed here')
    assert.equal(await importExtensionData(profile, storagePath, ID), 'brought')
    assert.equal(readFileSync(brought, 'utf8'), 'changed here')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a LevelDB folder without the MANIFEST its CURRENT names is dropped, not left torn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aster-import-ext-'))
  try {
    const profile = profileWithExtension(root)
    const local = join(profile, extensionStorageFolders(ID)[0] ?? '')
    mkdirSync(local, { recursive: true })
    writeFileSync(join(local, 'CURRENT'), 'MANIFEST-000009\n') // the manifest is missing
    writeFileSync(join(local, '000001.log'), 'torn')
    const storagePath = join(root, 'target-storage')
    assert.equal(await importExtensionData(profile, storagePath, ID), 'partial')
    assert.equal(realIo().exists(join(storagePath, extensionStorageFolders(ID)[0] ?? '')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
