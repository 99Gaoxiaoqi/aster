/**
 * Adding an extension from this computer: a folder loaded in place (Chrome's "Load unpacked"), or a
 * .crx / .zip package installed into the Extensions folder.
 *
 * The order is always the same and it is the point: read what is there, show what it asks for, and
 * only then load it. A load that happens before the prompt would be an extension already running when
 * the user says no.
 *
 * A package's files go to `<extensionsPath>/<id>/<version>_0`, the layout the store's own loader
 * expects, so it loads at every start and Remove can delete it. A folder is never copied: the user
 * edits it in place, and copying would give them two copies to keep in step.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { dialog, nativeImage } from 'electron'

import type { ExtensionPrompt, ExtensionResult } from '../../shared/extensions'

import { extensionId } from './crx'
import type { ExtensionManager, ExtensionSessionLike } from './manager'
import { checkManifest, generateKey, localizedText, type LocalManifest, type ManifestProblem } from './manifest'
import { manifestCapabilities } from './permissions'
import { readPackage } from './package'
import { extractZip } from './zip'

export interface InstallTarget {
  manager: ExtensionManager
  session: ExtensionSessionLike
  /** Where packages are unpacked: the same folder the web store library uses. */
  extensionsPath: string
  /** Asks the user, permissions in view. False means nothing is loaded. */
  confirm: (prompt: ExtensionPrompt) => Promise<boolean>
  /** The folder currently shown, for the native dialogs' parent. */
  window: Electron.BrowserWindow | null
}

const detailOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The user picked a folder (or cancelled): the native picker, one place. */
export const pickFolder = async (target: InstallTarget): Promise<string | null> => {
  const options: Electron.OpenDialogOptions = {
    title: 'Select an extension folder',
    buttonLabel: 'Load',
    properties: ['openDirectory']
  }
  const result =
    target.window === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(target.window, options)
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

/** The user picked a .crx/.zip (or cancelled). */
export const pickPackage = async (target: InstallTarget): Promise<string | null> => {
  const options: Electron.OpenDialogOptions = {
    title: 'Select an extension package',
    buttonLabel: 'Install',
    properties: ['openFile'],
    filters: [
      { name: 'Extension package', extensions: ['crx', 'zip'] },
      { name: 'All files', extensions: ['*'] }
    ]
  }
  const result =
    target.window === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(target.window, options)
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

/** A closed prompt is not a yes: every path that is not an explicit allow is a no. */
const ask = async (target: InstallTarget, prompt: Omit<ExtensionPrompt, 'id'>): Promise<boolean> =>
  target.confirm({ ...prompt, id: randomUUID() })

/** Its icon (the largest up to 128 px) as a data URL, when the folder has one this build can read. */
const iconOf = (folder: string, manifest: LocalManifest): string | undefined => {
  const sizes = Object.entries(manifest.icons ?? {})
    .map(([size, path]) => [Number(size), path] as const)
    .filter(([size]) => Number.isFinite(size) && size > 0 && size <= 128)
    .sort((a, b) => b[0] - a[0])
  const path = sizes[0]?.[1]
  if (path === undefined) return undefined
  const image = nativeImage.createFromPath(join(folder, path))
  return image.isEmpty() ? undefined : image.toDataURL()
}

/** Read a folder's manifest, and its name in the default language. */
export const readFolder = async (
  folder: string
): Promise<{ manifest: LocalManifest; name: string } | { problem: ManifestProblem }> => {
  const text = await fs.readFile(join(folder, 'manifest.json'), 'utf8').catch(() => null)
  const checked = checkManifest(text)
  if ('problem' in checked) return { problem: checked.problem }
  let name = checked.manifest.name ?? ''
  if (name.startsWith('__MSG_') && checked.manifest.default_locale !== undefined) {
    const messages = await fs
      .readFile(join(folder, '_locales', checked.manifest.default_locale, 'messages.json'), 'utf8')
      .then((body) => JSON.parse(body.replace(/^\uFEFF/, '')) as unknown)
      .catch(() => null)
    name = localizedText(name, messages)
  }
  return { manifest: checked.manifest, name }
}

/**
 * Load unpacked: a folder of the user's with a manifest.json, loaded where it is and remembered so
 * every start loads it from there.
 */
export const loadUnpackedFolder = async (
  target: InstallTarget,
  picked: string
): Promise<ExtensionResult> => {
  const folder = resolve(picked)
  const read = await readFolder(folder)
  if ('problem' in read) return { code: read.problem }
  const { manifest, name } = read
  if (target.manager.unpackedAt(folder) !== null) return { code: 'already', name }
  const loadedHere = target.session.extensions.getAllExtensions().some((extension) => extension.path === folder)
  if (loadedHere) return { code: 'already', name }
  const icon = iconOf(folder, manifest)
  const capabilities = manifestCapabilities(manifest)
  const allowed = await ask(target, {
    name,
    version: manifest.version ?? '',
    description: manifest.description ?? '',
    permissions: capabilities.permissions,
    sites: capabilities.sites,
    source: 'folder',
    ...(icon === undefined ? {} : { icon })
  })
  if (!allowed) return { code: 'cancelled', name }
  try {
    const extension = await target.session.extensions.loadExtension(folder)
    target.manager.rememberUnpacked(extension, folder)
    return { code: 'added', name: extension.name }
  } catch (error) {
    return { code: 'failed', name, detail: detailOf(error) }
  }
}

/**
 * Install from file: a .crx (signature verified) or a .zip (its manifest's key, or one made and kept
 * for it), unpacked into the Extensions folder as a store install is.
 *
 * An extension already installed under the same id is replaced; a folder the user loaded unpacked is
 * not touched - the package would be a second copy of the same extension with its data elsewhere.
 */
export const installPackageFile = async (
  target: InstallTarget,
  picked: string
): Promise<ExtensionResult> => {
  let buffer: Buffer
  try {
    buffer = await fs.readFile(picked)
  } catch (error) {
    return { code: 'failed', detail: detailOf(error) }
  }
  const read = readPackage(buffer)
  if ('problem' in read) return { code: read.problem }
  const { manifest, name } = read
  const key = read.key ?? manifest.key ?? target.manager.keyFor(name, generateKey)
  const id = extensionId(Buffer.from(key, 'base64'))
  if (target.manager.unpackedPath(id) !== null) return { code: 'already', name }

  const current = target.session.extensions.getExtension(id) ?? undefined
  const off = target.manager.turnedOff(id)
  const replaces = current?.version ?? off?.version
  const capabilities = manifestCapabilities(manifest)
  const allowed = await ask(target, {
    name,
    version: manifest.version ?? '',
    description: manifest.description ?? '',
    permissions: capabilities.permissions,
    sites: capabilities.sites,
    source: 'file',
    ...(replaces === undefined ? {} : { replaces })
  })
  if (!allowed) return { code: 'cancelled', name }

  const staging = join(target.extensionsPath, '.staging', randomUUID())
  try {
    await fs.mkdir(staging, { recursive: true })
    await extractZip(read.archive, staging)
    const folder = join(staging, ...read.root.split('/').filter(Boolean))
    const checked = await readFolder(folder)
    if ('problem' in checked) return { code: checked.problem, name }
    await fs.writeFile(
      join(folder, 'manifest.json'),
      JSON.stringify({ ...manifest, key }, null, 2),
      'utf8'
    )
    const installedTo = join(target.extensionsPath, id, `${manifest.version ?? '0'}_0`)
    // What sits at this exact path is moved aside, not deleted: a load that fails must not leave the
    // user with neither version. Only a successful load makes the backup disposable.
    const backup = `${installedTo}.previous`
    let hadPrevious = false
    if (existsSync(installedTo)) {
      await fs.rm(backup, { recursive: true, force: true })
      await fs.rename(installedTo, backup)
      hadPrevious = true
    }
    await fs.mkdir(join(target.extensionsPath, id), { recursive: true })
    await fs.rename(folder, installedTo)
    if (current !== undefined) target.session.extensions.removeExtension(id)
    try {
      const extension = await target.session.extensions.loadExtension(installedTo)
      const oldPath = current?.path ?? off?.path
      if (oldPath !== undefined && oldPath !== installedTo && oldPath.startsWith(target.extensionsPath)) {
        await fs.rm(oldPath, { recursive: true, force: true }).catch(() => undefined)
      }
      if (hadPrevious) await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined)
      if (off !== undefined) target.manager.reinstalled(id)
      return { code: replaces === undefined ? 'added' : 'updated', name: extension.name }
    } catch (error) {
      // Put back what was there before, and say the install failed. An extension silently missing
      // after a failed update is worse than the update not happening.
      await fs.rm(installedTo, { recursive: true, force: true }).catch(() => undefined)
      if (hadPrevious) {
        await fs.rename(backup, installedTo).catch(() => undefined)
        await target.session.extensions.loadExtension(installedTo).catch(() => undefined)
      }
      throw error
    }
  } catch (error) {
    return { code: 'failed', name, detail: detailOf(error) }
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Chrome's Reload for an unpacked extension: unloaded and loaded again from its folder. */
export const reloadUnpacked = async (target: InstallTarget, id: string): Promise<ExtensionResult> => {
  const folder = target.manager.unpackedPath(id)
  if (folder === null) return { code: 'failed' }
  if (!existsSync(join(folder, 'manifest.json'))) return { code: 'missing-folder' }
  const read = await readFolder(folder)
  if ('problem' in read) return { code: read.problem }
  if (target.manager.turnedOff(id) !== undefined) {
    target.manager.refreshDisabled(id, {
      name: read.name,
      version: read.manifest.version ?? '',
      description: read.manifest.description ?? ''
    })
    return { code: 'added', name: read.name }
  }
  if (target.session.extensions.getExtension(id) != null) {
    target.session.extensions.removeExtension(id)
  }
  try {
    const extension = await target.session.extensions.loadExtension(folder)
    target.manager.rememberUnpacked(extension, folder, id)
    return { code: 'added', name: extension.name }
  } catch (error) {
    return { code: 'failed', name: read.name, detail: detailOf(error) }
  }
}
