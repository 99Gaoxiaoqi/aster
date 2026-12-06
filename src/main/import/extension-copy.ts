/**
 * Copying an extension's files and its own storage into this browser, idempotently.
 *
 * Two imports can be started from two windows; both may find the same extension. They must not both unpack
 * it into the same folder (the second would see a half-written `manifest.json`, or write one version's files
 * over another's). So work is keyed by destination and shared: the second caller waits on the first
 * result instead of starting a second copy.
 *
 * An existing folder with the same id and version is *not* overwritten: the local copy may already have
 * been updated or repaired, and an import is not the owner of it. That is also why the same id at the same
 * version is "already here" rather than a fresh install: the extension starts with the settings and data
 * brought below, so it does not show its first-run page and does not write defaults over what came over.
 *
 * The storage folders are LevelDB and are copied whole, LOCK left out (a running browser holds it). A
 * LevelDB's `CURRENT` must name a `MANIFEST-*` that is there; otherwise the copy is torn and is dropped
 * rather than left for the extension to fail on later.
 */
import { randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { extensionStorageFolders } from './extensions'

/** Share one promise per key: concurrent callers wait for the first rather than repeat the work. */
export const singleFlight = <T>(
  map: Map<string, Promise<T>>,
  key: string,
  work: () => Promise<T>
): Promise<T> => {
  const existing = map.get(key)
  if (existing !== undefined) return existing
  const started = work().finally(() => {
    map.delete(key)
  })
  map.set(key, started)
  return started
}

const extensionCopies = new Map<string, Promise<ExtensionFilesResult>>()
const dataCopies = new Map<string, Promise<ExtensionDataResult>>()

export type ExtensionFilesResult = 'copied' | 'present' | 'missing' | 'failed'
export type ExtensionDataResult = 'brought' | 'partial' | 'none' | 'failed'

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

const copyFolder = async (from: string, to: string): Promise<void> => {
  await mkdir(dirname(to), { recursive: true })
  const temporary = `${to}.aster-import-${randomUUID()}`
  try {
    await cp(from, temporary, {
      recursive: true,
      filter: (source) => !/[\\/]LOCK$/.test(source)
    })
    await rename(temporary, to)
  } catch (error) {
    await rm(temporary, { recursive: true, force: true }).catch(() => undefined)
    // A destination that appeared while this copy ran is the concurrent case, already handled by
    // singleFlight; anything still here is a real failure the caller reports.
    if (await exists(to)) return
    throw error
  }
}

/**
 * Copy an installed extension folder into `<extensionsRoot>/<id>/<version>_0` - the layout the store
 * loader reads at every start. The source is never modified; a running browser is fine.
 */
export const importExtensionFiles = (
  sourceFolder: string,
  extensionsRoot: string,
  extension: { id: string; version: string }
): Promise<ExtensionFilesResult> => {
  const destination = join(extensionsRoot, extension.id, `${extension.version}_0`)
  return singleFlight(extensionCopies, destination.toLowerCase(), async () => {
    if (!(await exists(join(sourceFolder, 'manifest.json')))) return 'missing'
    if (await exists(join(destination, 'manifest.json'))) return 'present'
    // A folder with no manifest is an interrupted unpack, not the target's data: replace it.
    if (await exists(destination)) await rm(destination, { recursive: true, force: true }).catch(() => undefined)
    try {
      await copyFolder(sourceFolder, destination)
      return (await exists(join(destination, 'manifest.json'))) ? 'copied' : 'failed'
    } catch {
      return 'failed'
    }
  })
}

const wholeLevelDb = async (dir: string): Promise<boolean> => {
  try {
    const current = (await readFile(join(dir, 'CURRENT'), 'utf8')).trim()
    return /^MANIFEST-\d+$/.test(current) && (await exists(join(dir, current)))
  } catch {
    return false
  }
}

/**
 * Bring `id`'s own storage (chrome.storage local/sync, IndexedDB) from the source profile into the target
 * session's storage path. Nothing already there is replaced: that is the target's data, not the source's.
 */
export const importExtensionData = (
  sourceProfile: string,
  storagePath: string,
  id: string
): Promise<ExtensionDataResult> => {
  if (!/^[a-p]{32}$/.test(id)) return Promise.resolve('none')
  const key = `${storagePath.toLowerCase()}\u0000${id}`
  return singleFlight(dataCopies, key, async () => {
    let broughtSomething = false
    let partial = false
    let failed = false
    for (const relative of extensionStorageFolders(id)) {
      const from = join(sourceProfile, relative)
      const to = join(storagePath, relative)
      if (!(await exists(from))) continue
      if (await exists(to)) {
        broughtSomething = true // the target already has it: the extension starts with data, which is the goal
        continue
      }
      try {
        await copyFolder(from, to)
        // A blob folder has no LevelDB manifest; a leveldb folder without one is torn and not kept.
        if (!relative.endsWith('.blob') && !(await wholeLevelDb(to))) {
          await rm(to, { recursive: true, force: true }).catch(() => undefined)
          partial = true
          continue
        }
        broughtSomething = true
      } catch {
        failed = true
      }
    }
    if (failed) return 'failed'
    if (partial) return 'partial'
    return broughtSomething ? 'brought' : 'none'
  })
}
