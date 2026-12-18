/**
 * @kind regression
 *
 * The extension runtime's pure pieces: optional permission semantics and persistence, per-profile
 * extension sets, and worker-event acknowledgement holding.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  addGrants,
  containsAll,
  declaredPermissions,
  EMPTY_SET,
  grantsToWrite,
  heldPermissions,
  permissionSet,
  toRemove,
  toRequest,
  withGrants
} from '../src/shared/extension-permissions'
import { ChromePermissions } from '../src/main/extensions/crx-permissions'
import { writeGrants } from '../src/main/extensions/granted-folder'
import { EventAckTracker } from '../src/main/extensions/event-ack'
import { ExtensionManager, type ExtensionRegistry, type LoadedExtension } from '../src/main/extensions/manager'
import { savedExtensions, type LocalManifest } from '../src/main/extensions/manifest'
import { ProfileExtensionManager } from '../src/main/extensions/profile-extensions'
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

const writeExtensionFolder = (root: string, name: string, manifest: Partial<LocalManifest> = {}): string => {
  const folder = path.join(root, name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ manifest_version: 3, name, version: '1.0.0', ...manifest }))
  return folder
}

class FakeRegistry implements ExtensionRegistry {
  readonly loaded = new Map<string, LoadedExtension>()
  getExtension(id: string): LoadedExtension | undefined {
    return this.loaded.get(id)
  }
  getAllExtensions(): LoadedExtension[] {
    return [...this.loaded.values()]
  }
  async loadExtension(folder: string): Promise<LoadedExtension> {
    const manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8')) as LocalManifest
    const id = makeExtensionId(folder)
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

test('optional permissions are requested, held, removed and written as grants', () => {
  const manifest = {
    permissions: ['storage'],
    optional_permissions: ['bookmarks'],
    host_permissions: ['https://example.com/*'],
    optional_host_permissions: ['https://*/*']
  }
  const required = declaredPermissions(manifest).required
  assert.deepEqual(required.permissions, ['storage'])
  assert.deepEqual(required.origins, ['https://example.com/*'])

  const first = toRequest(manifest, EMPTY_SET, { permissions: ['bookmarks'], origins: ['https://other.test/*'] })
  assert.ok(!('error' in first))
  if ('error' in first) return
  assert.deepEqual(first.missing, { permissions: ['bookmarks'], origins: ['https://other.test/*'] })
  assert.equal(containsAll(heldPermissions(manifest, EMPTY_SET), { permissions: ['bookmarks'], origins: [] }), false)

  const granted = addGrants(EMPTY_SET, first.missing)
  assert.equal(containsAll(heldPermissions(manifest, granted), first.missing), true)
  const again = toRequest(manifest, granted, { permissions: ['bookmarks'], origins: ['https://other.test/*'] })
  assert.ok(!('error' in again) && again.missing.permissions.length === 0 && again.missing.origins.length === 0)

  const removal = toRemove(manifest, granted, { permissions: ['bookmarks'], origins: [] })
  assert.ok(!('error' in removal))
  if ('error' in removal) return
  assert.deepEqual(removal.removed.permissions, ['bookmarks'])
  assert.equal(containsAll(heldPermissions(manifest, removal.granted), { permissions: ['bookmarks'], origins: [] }), false)

  const unlisted = toRequest(manifest, EMPTY_SET, { permissions: ['history'], origins: [] })
  assert.ok('error' in unlisted)
  const requiredRemoval = toRemove(manifest, EMPTY_SET, { permissions: ['storage'], origins: [] })
  assert.ok('error' in requiredRemoval)
})

test('managed manifests keep optional grants separate from required permissions', () => {
  const manifest = { manifest_version: 3, name: 'x', version: '1', permissions: ['storage'], optional_permissions: ['bookmarks'] }
  const grants = grantsToWrite(manifest, { permissions: ['bookmarks'], origins: [] })
  assert.deepEqual(grants, { permissions: ['bookmarks'], origins: [] })
  const written = withGrants(manifest, grants)
  assert.deepEqual(written.permissions, ['storage', 'bookmarks'])
  assert.deepEqual((written as Record<string, unknown>)['aster_granted'], grants)
  const cleaned = withGrants(written, EMPTY_SET)
  assert.deepEqual(cleaned.permissions, ['storage'])
  assert.equal('aster_granted' in cleaned, false)
})

test('grant records persist across a restart and disappear when the extension is removed', async () => {
  const root = scratch('aster-grants-')
  const record = path.join(root, 'extensions.json')
  const registry = new FakeRegistry()
  const manager = new ExtensionManager(record, { extensions: registry }, { changed: () => undefined })
  const folder = writeExtensionFolder(root, 'granted')
  const id = makeExtensionId(folder)
  const extension = await registry.loadExtension(folder)
  manager.rememberUnpacked(extension, folder)
  manager.setGranted(id, { permissions: ['bookmarks'], origins: ['https://example.com/*'] })
  assert.deepEqual(manager.granted(id), { permissions: ['bookmarks'], origins: ['https://example.com/*'] })
  const saved = JSON.parse(readFileSync(record, 'utf8')) as { granted: Record<string, unknown> }
  assert.ok(saved.granted[id] !== undefined)

  const restarted = new ExtensionManager(record, { extensions: new FakeRegistry() }, { changed: () => undefined })
  assert.deepEqual(restarted.granted(id), { permissions: ['bookmarks'], origins: ['https://example.com/*'] })
  assert.deepEqual(savedExtensions({ granted: { bad: 3, [id]: { permissions: ['bookmarks'], origins: [] } } }).granted, {
    [id]: { permissions: ['bookmarks'], origins: [] }
  })
  await restarted.uninstall(id)
  assert.deepEqual(restarted.granted(id), EMPTY_SET)
})

test('a profile extension manager loads and unloads the shared extension set in its own session', async () => {
  const root = scratch('aster-profile-ext-')
  const record = path.join(root, 'extensions.json')
  const defaultRegistry = new FakeRegistry()
  const defaultManager = new ExtensionManager(record, { extensions: defaultRegistry }, { changed: () => undefined })
  const folder = writeExtensionFolder(root, 'shared')
  const id = makeExtensionId(folder)
  defaultManager.rememberUnpacked(await defaultRegistry.loadExtension(folder), folder)

  const profileRegistry = new FakeRegistry()
  const profile = new ProfileExtensionManager(defaultManager, { extensions: profileRegistry } as never)
  assert.equal(profile.managedRows().find((row) => row.id === id)?.enabled, false)
  await profile.setEnabled(id, true)
  assert.ok(profileRegistry.getExtension(id) !== undefined, 'enabled extension loads in the profile session')
  assert.equal(profile.managedRows().find((row) => row.id === id)?.enabled, true)

  profile.setGranted(id, permissionSet({ permissions: ['bookmarks'], origins: [] }))
  assert.deepEqual(defaultManager.granted(id), { permissions: ['bookmarks'], origins: [] })

  await profile.setEnabled(id, false)
  assert.equal(profileRegistry.getExtension(id), undefined, 'disabled extension unloads from the profile session')
  assert.equal(defaultRegistry.getExtension(id), undefined, 'and from the default session')
})

test('worker event acknowledgement ends the held task and rejects another extension token', async () => {
  let ended = 0
  const delivered: Array<{ ack?: string }> = []
  const tracker = new EventAckTracker(20)
  tracker.start(
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    { startTask: () => ({ end: () => { ended += 1 } }) },
    (event) => delivered.push(event),
    { name: 'bookmarks.onCreated', args: [] }
  )
  const ack = delivered[0]?.ack ?? ''
  assert.ok(ack.startsWith('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:'))
  assert.equal(tracker.ack('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', ack), false)
  assert.equal(ended, 0)
  assert.equal(tracker.ack('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ack), true)
  assert.equal(ended, 1)
  assert.equal(tracker.ack('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ack), false, 'an ack is consumed once')

  tracker.start(
    'cccccccccccccccccccccccccccccccc',
    { startTask: () => ({ end: () => { ended += 1 } }) },
    () => undefined,
    { name: 'history.onVisited', args: [] }
  )
  await new Promise((resolve) => setTimeout(resolve, 35))
  assert.equal(ended, 2, 'the hold expires when no ack arrives')
})

test('optional permission requests need a gesture and ask once; managed folders write grants', async () => {
  const root = scratch('aster-permissions-')
  const record = path.join(root, 'extensions.json')
  const registry = new FakeRegistry()
  const manager = new ExtensionManager(record, { extensions: registry }, { changed: () => undefined })
  const folder = writeExtensionFolder(root, 'requested', {
    permissions: ['storage'],
    optional_permissions: ['bookmarks'],
    host_permissions: ['https://example.com/*'],
    optional_host_permissions: ['https://*/*']
  })
  const id = makeExtensionId(folder)
  const extension = await registry.loadExtension(folder)
  manager.rememberUnpacked(extension, folder)
  let asked = 0
  const permissions = new ChromePermissions({
    session: { extensions: registry } as never,
    store: manager,
    ask: async (_caller, missing) => {
      asked += 1
      assert.deepEqual(missing, { permissions: ['bookmarks'], origins: ['https://other.test/*'] })
      return true
    },
    notify: () => undefined,
    extensionsFolder: ''
  })
  const caller = { extensionId: id, manifest: extension.manifest as LocalManifest }
  const ask = { permissions: ['bookmarks'], origins: ['https://other.test/*'] }
  await assert.rejects(() => permissions.request(caller, ask, false), /user gesture/)
  assert.equal(asked, 0)
  assert.equal(await permissions.request(caller, ask, true), true)
  assert.equal(asked, 1)
  assert.equal(permissions.contains(caller, ask), true)
  assert.throws(() => permissions.remove(caller, { permissions: ['storage'], origins: [] }), /required/)
  assert.equal(permissions.remove(caller, ask), true)
  assert.equal(permissions.contains(caller, ask), false)

  const written = await writeGrants(folder, ask)
  assert.equal(written, 'hosts')
  const manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8')) as Record<string, unknown>
  assert.deepEqual(manifest['aster_granted'], ask)
  assert.deepEqual(manifest['permissions'], ['storage', 'bookmarks'])
  assert.deepEqual(manifest['host_permissions'], ['https://example.com/*', 'https://other.test/*'])
  assert.equal(await writeGrants(folder, { permissions: [], origins: [] }), 'hosts')
  const cleaned = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8')) as Record<string, unknown>
  assert.equal('aster_granted' in cleaned, false)
  assert.deepEqual(cleaned['permissions'], ['storage'])
  assert.deepEqual(cleaned['host_permissions'], ['https://example.com/*'])
})
