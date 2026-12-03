/**
 * @kind regression
 *
 * The extension state machine: on or off, remembered where it lives, loaded again at the next start,
 * pinned, removed - and never a report of success whose record is not on disk.
 *
 * Electron has no "disabled" state, so "off" here means unloaded plus a record. That record is the
 * whole feature: lose it and a store install cannot be turned back on, which is worse than not
 * offering the switch at all. So most of these tests are about the file, not the in-memory list.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MissingFilesError, ExtensionManager, type ExtensionRegistry, type LoadedExtension } from '../src/main/extensions/manager'
import { generateKey, idOfKey, type LocalManifest } from '../src/main/extensions/manifest'
import { makeExtensionId } from './extensions-fixture'

const dirs: string[] = []
const scratch = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
test.after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

/** A folder that looks like an extension on disk: the manager reads manifests only when loading. */
const writeExtensionFolder = (root: string, name: string, manifest: Partial<LocalManifest> = {}): string => {
  const folder = path.join(root, name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    path.join(folder, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name, version: '1.0.0', ...manifest })
  )
  return folder
}

/** A session's extension registry, with the one rule that matters: an id comes from the key or the path. */
class FakeRegistry implements ExtensionRegistry {
  readonly loaded = new Map<string, LoadedExtension>()
  loads = 0

  getExtension(id: string): LoadedExtension | undefined {
    return this.loaded.get(id)
  }

  getAllExtensions(): LoadedExtension[] {
    return [...this.loaded.values()]
  }

  async loadExtension(folder: string): Promise<LoadedExtension> {
    this.loads += 1
    const manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8')) as LocalManifest
    const id = typeof manifest.key === 'string' ? idOfKey(manifest.key) : makeExtensionId(folder)
    if (id === null) throw new Error('bad key')
    if (this.loaded.has(id)) throw new Error('already loaded')
    const extension: LoadedExtension = {
      id,
      name: typeof manifest.name === 'string' ? manifest.name : 'unnamed',
      version: manifest.version ?? '0',
      path: folder,
      url: `chrome-extension://${id}/`,
      manifest
    }
    this.loaded.set(id, extension)
    return extension
  }

  removeExtension(id: string): void {
    this.loaded.delete(id)
  }
}

const setUp = (): {
  root: string
  record: string
  registry: FakeRegistry
  manager: ExtensionManager
  changes: () => number
} => {
  const root = scratch('aster-ext-')
  const record = path.join(root, 'extensions.json')
  const registry = new FakeRegistry()
  let changes = 0
  const manager = new ExtensionManager(
    record,
    { extensions: registry },
    {
      changed: () => {
        changes += 1
      }
    }
  )
  return { root, record, registry, manager, changes: () => changes }
}

test('a folder loaded unpacked is remembered, and loaded again from there at the next start', async () => {
  const { root, record, registry, manager } = setUp()
  const folder = writeExtensionFolder(root, 'unpacked-one')
  const id = makeExtensionId(folder)

  const extension = await registry.loadExtension(folder)
  manager.rememberUnpacked(extension, folder)

  const saved = JSON.parse(readFileSync(record, 'utf8')) as { unpacked: Record<string, { path: string }> }
  assert.equal(saved.unpacked[id]?.path, folder)

  // A fresh manager and a fresh registry, as the next launch has: the folder loads without being asked.
  const next = new FakeRegistry()
  const restarted = new ExtensionManager(record, { extensions: next }, { changed: () => undefined })
  await restarted.loadUnpackedFolders()
  assert.deepEqual([...next.loaded.keys()], [id])
  assert.equal(restarted.list()[0]?.unpacked?.path, folder)
})

test('a folder that is gone is listed off, with missingFiles, instead of vanishing', async () => {
  const { root, record, registry, manager } = setUp()
  const folder = writeExtensionFolder(root, 'gone')
  manager.rememberUnpacked(await registry.loadExtension(folder), folder)
  registry.removeExtension(makeExtensionId(folder))
  rmSync(folder, { recursive: true, force: true })

  const rows = manager.list()
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.enabled, false)
  assert.equal(rows[0]?.missingFiles, true)
  assert.equal(rows[0]?.unpacked?.path, folder)
})

test('turning off unloads and records where it lives; turning on loads from that path again', async () => {
  const { root, record, registry, manager } = setUp()
  const folder = writeExtensionFolder(root, 'toggle')
  const id = makeExtensionId(folder)
  await registry.loadExtension(folder)
  manager.rememberUnpacked(registry.getExtension(id)!, folder)

  await manager.setEnabled(id, false)
  assert.equal(registry.getExtension(id), undefined, 'off means unloaded')
  const saved = JSON.parse(readFileSync(record, 'utf8')) as { disabled: Record<string, { path: string }> }
  assert.equal(saved.disabled[id]?.path, folder)
  assert.equal(manager.list()[0]?.enabled, false)

  await manager.setEnabled(id, true)
  assert.equal(registry.getExtension(id)?.path, folder, 'on means loaded from the recorded path')
  const after = JSON.parse(readFileSync(record, 'utf8')) as { disabled: Record<string, unknown> }
  assert.deepEqual(after.disabled, {})
})

test('turning on one whose files are gone refuses with the reason, rather than a switch that did nothing', async () => {
  const { root, registry, manager } = setUp()
  const folder = writeExtensionFolder(root, 'will-vanish', { name: 'Vanish' })
  const id = makeExtensionId(folder)
  await registry.loadExtension(folder)
  manager.rememberUnpacked(registry.getExtension(id)!, folder)
  await manager.setEnabled(id, false)
  rmSync(folder, { recursive: true, force: true })

  await assert.rejects(() => manager.setEnabled(id, true), (error: unknown) => {
    assert.ok(error instanceof MissingFilesError)
    assert.match(error.message, /Vanish/)
    return true
  })
  assert.equal(registry.getExtension(id), undefined)
})

test('disabled store installs are unloaded at startup, and unpacked folders are loaded after', async () => {
  const { root, record, registry } = setUp()
  const storeFolder = writeExtensionFolder(root, 'store-one')
  const unpacked = writeExtensionFolder(root, 'unpacked-two')
  const storeId = makeExtensionId(storeFolder)
  const unpackedId = makeExtensionId(unpacked)
  await registry.loadExtension(storeFolder)
  await registry.loadExtension(unpacked)
  const manager = new ExtensionManager(
    record,
    { extensions: registry },
    { changed: () => undefined }
  )
  manager.rememberUnpacked(registry.getExtension(unpackedId)!, unpacked)
  await manager.setEnabled(storeId, false)
  assert.equal(registry.getExtension(storeId), undefined)
  assert.equal(registry.getExtension(unpackedId)?.id, unpackedId)

  // A fresh launch: the store library loads both, then the record says which are off.
  const next = new FakeRegistry()
  await next.loadExtension(storeFolder)
  await next.loadExtension(unpacked)
  const restarted = new ExtensionManager(record, { extensions: next }, { changed: () => undefined })
  restarted.applyDisabled()
  await restarted.loadUnpackedFolders()
  assert.equal(next.getExtension(storeId), undefined)
  assert.ok(next.getExtension(unpackedId) !== undefined)
})

test('pinning keeps an explicit order, and removing an extension drops its pin with it', async () => {
  const { root, registry, manager } = setUp()
  const a = writeExtensionFolder(root, 'a')
  const b = writeExtensionFolder(root, 'b')
  const idA = makeExtensionId(a)
  const idB = makeExtensionId(b)
  await registry.loadExtension(a)
  await registry.loadExtension(b)

  manager.setPinned(idB, true)
  manager.setPinned(idA, true)
  const pinned = manager.list().filter((row) => row.pinned)
  assert.deepEqual(pinned.map((row) => row.id), [idB, idA])
  assert.deepEqual(pinned.map((row) => row.pinnedAt), [0, 1])

  manager.setPinned(idB, false)
  assert.deepEqual(manager.list().filter((row) => row.pinned).map((row) => row.id), [idA])
})

test('removing a store install asks the store library to delete it, and forgets the record', async () => {
  const { root, record, registry } = setUp()
  const folder = writeExtensionFolder(root, 'store')
  const id = makeExtensionId(folder)
  await registry.loadExtension(folder)
  const removed: string[] = []
  const manager = new ExtensionManager(
    record,
    { extensions: registry },
    {
      changed: () => undefined,
      removed: (removedId) => removed.push(removedId),
      removeStorePackage: async (removedId) => {
        removed.push(`package:${removedId}`)
      }
    }
  )
  manager.setPinned(id, true)
  await manager.uninstall(id)

  assert.deepEqual(removed, [`package:${id}`, id])
  assert.equal(manager.has(id), false)
  assert.equal(registry.getExtension(id), undefined, 'a store install is unloaded too')
  const saved = JSON.parse(readFileSync(record, 'utf8')) as { pinned: string[] }
  assert.deepEqual(saved.pinned, [])
})

test('removing an unpacked extension leaves the folder alone: it is the user’s', async () => {
  const { root, registry, manager } = setUp()
  const folder = writeExtensionFolder(root, 'mine')
  const id = makeExtensionId(folder)
  manager.rememberUnpacked(await registry.loadExtension(folder), folder)
  await manager.uninstall(id)
  assert.equal(registry.getExtension(id), undefined)
  assert.equal(existsSync(path.join(folder, 'manifest.json')), true, 'the folder is never deleted')
  assert.equal(manager.unpackedPath(id), null)
})

test('a hand-edited record file is sanitised, not trusted, and a corrupt one is kept aside', () => {
  const root = scratch('aster-ext-')
  const record = path.join(root, 'extensions.json')
  writeFileSync(
    record,
    JSON.stringify({
      pinned: ['a', 7, '', 'b'],
      disabled: { a: { path: '/x', name: 'A', version: '1', description: '' }, broken: 'nope' },
      unpacked: { c: { path: '' }, d: { path: '/d', name: 'D' } },
      keys: { e: 'key', bad: 3 }
    })
  )
  const manager = new ExtensionManager(record, { extensions: new FakeRegistry() }, { changed: () => undefined })
  const rows = manager.list()
  // The one record that could be a row (a real path) is listed off; the empty one is not invented.
  assert.deepEqual(rows.map((row) => row.id).sort(), ['a', 'd'])
  assert.equal(manager.list().find((row) => row.id === 'd')?.name, 'D')

  writeFileSync(record, '{ "pinned": [')
  const recovered = new ExtensionManager(record, { extensions: new FakeRegistry() }, { changed: () => undefined })
  assert.deepEqual(recovered.list(), [])
  assert.ok(recovered.corruptCopy() !== null, 'the unreadable file has to be kept and named')
})

test('a reload that gives an extension another id carries its pin across', async () => {
  const { root, registry, manager } = setUp()
  const folder = writeExtensionFolder(root, 'reload')
  const before = makeExtensionId(folder)
  await registry.loadExtension(folder)
  manager.setPinned(before, true)

  // A key added to the manifest changes the id, which is exactly why `rememberUnpacked` takes `was`.
  const key = generateKey()
  writeFileSync(
    path.join(folder, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'reload', version: '2.0.0', key })
  )
  const after = idOfKey(key)
  assert.ok(after !== null)
  const reloaded: LoadedExtension = {
    id: after,
    name: 'reload',
    version: '2.0.0',
    path: folder,
    url: `chrome-extension://${after}/`,
    manifest: { manifest_version: 3, name: 'reload', version: '2.0.0', key }
  }
  registry.removeExtension(before)
  manager.rememberUnpacked(reloaded, folder, before)
  assert.deepEqual(manager.list().filter((row) => row.pinned).map((row) => row.id), [after])
})
