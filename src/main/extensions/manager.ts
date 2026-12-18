/**
 * The browser's extensions as `chrome://extensions` manages them: on or off, pinned to the toolbar
 * or not, removed, and loaded from a folder of the user's.
 *
 * Electron has no "disabled" state, so turning one off is unloading it and remembering where it lives
 * to load it again. That record (`extensions.json`) is the only reason a store install can be turned
 * off at all: Chromium's own install is on or removed.
 *
 * Three lists, and they are not the same list:
 *   - loaded now (`session.extensions.getAllExtensions()`),
 *   - turned off, recorded with the path and what it was,
 *   - loaded unpacked and not loading now (its folder went, or it failed to load): listed off, so it
 *     can be fixed and reloaded rather than silently disappearing.
 *
 * Every mutation writes the file before it answers. A toggle that reports success and loses the
 * record on disk is the silent-success shape this project keeps finding.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { InstalledExtension } from '../../shared/extensions'
import { EMPTY_SET, isEmpty, type PermissionSet } from '../../shared/extension-permissions'
import { readJsonFile, writeJsonFileAtomic } from '../store-file'

import type { ManagedRow } from './management'
import {
  EMPTY_EXTENSIONS,
  optionsPage,
  savedExtensions,
  type LocalManifest,
  type SavedExtensions,
  type UnpackedRecord
} from './manifest'

/** What the manager needs of an Electron extension; `Electron.Extension` satisfies it. */
export interface LoadedExtension {
  id: string
  name: string
  version: string
  path: string
  url: string
  manifest: LocalManifest
}

/** What the manager needs of a session's extension registry; `Session['extensions']` satisfies it. */
export interface ExtensionRegistry {
  getExtension(id: string): LoadedExtension | null | undefined
  getAllExtensions(): LoadedExtension[]
  loadExtension(path: string, options?: Electron.LoadExtensionOptions): Promise<LoadedExtension>
  removeExtension(id: string): void
}

export interface ExtensionSessionLike {
  extensions: ExtensionRegistry
}

/** Turning an extension on whose files are gone: it has to be installed again. */
export class MissingFilesError extends Error {
  constructor(name: string) {
    super(`${name}'s files are missing. Remove it and install it again.`)
    this.name = 'MissingFilesError'
  }
}

export interface ExtensionManagerOptions {
  /** Something changed that a surface shows (the settings list, a toolbar). */
  changed: () => void
  /** It was removed: the shims' bookkeeping gets to forget it. */
  removed?: (id: string) => void
  /**
   * Delete a store install's folder (`<extensionsPath>/<id>`). Injected rather than imported so this
   * file stays runnable without Electron: the manager's own rules are what the tests exercise.
   */
  removeStorePackage?: (id: string) => Promise<void>
}

export class ExtensionManager {
  private state: SavedExtensions | null = null
  /** A file that could not be read, kept aside by store-file: a surface can say where. */
  private recoverNote: string | null = null

  constructor(
    private readonly file: string,
    private readonly session: ExtensionSessionLike,
    private readonly options: ExtensionManagerOptions
  ) {}

  /** An extension as loaded, with Electron's `null` folded into the interface's `undefined`. */
  private loaded(id: string): LoadedExtension | undefined {
    return this.session.extensions.getExtension(id) ?? undefined
  }

  /** What was saved, with what a hand edit or an older file lacks as the defaults. */
  private saved(): SavedExtensions {
    if (this.state === null) {
      const read = readJsonFile<SavedExtensions>(this.file, savedExtensions, {
        ...EMPTY_EXTENSIONS
      })
      if (read.ok === 'recovered') this.recoverNote = read.backup ?? read.file
      this.state = read.value
    }
    return this.state
  }

  private update(next: Partial<SavedExtensions>): void {
    const merged = { ...this.saved(), ...next }
    // Written before the copy in memory moves: a caller that sees the new state can trust the file.
    writeJsonFileAtomic(this.file, merged)
    this.state = merged
    this.options.changed()
  }

  /** Where the unreadable file was kept, if there was one. */
  corruptCopy(): string | null {
    return this.recoverNote
  }

  /**
   * At startup, after the store library loaded what it installed: load the folders the user loaded
   * unpacked, from where they are. A folder that is gone or fails to load stays listed, off.
   */
  async loadUnpackedFolders(): Promise<void> {
    const { unpacked, disabled } = this.saved()
    for (const [id, record] of Object.entries(unpacked)) {
      if (id in disabled || !existsSync(join(record.path, 'manifest.json'))) continue
      if (this.loaded(id) !== undefined) continue
      try {
        const extension = await this.session.extensions.loadExtension(record.path)
        this.rememberUnpacked(extension, record.path, id)
      } catch (error) {
        console.warn(`[extensions] unpacked ${record.path} did not load:`, error)
      }
    }
  }

  /** At startup, after everything installed is loaded: unload the ones the user turned off. */
  applyDisabled(): void {
    for (const id of Object.keys(this.saved().disabled)) {
      if (this.loaded(id) !== undefined) this.session.extensions.removeExtension(id)
    }
  }

  /** What settings shows: loaded, turned off, and recorded-but-not-loading, pinned first then by name. */
  list(): InstalledExtension[] {
    const { pinned, disabled, unpacked } = this.saved()
    const position = (id: string): { pinned: boolean; pinnedAt?: number } =>
      pinned.includes(id) ? { pinned: true, pinnedAt: pinned.indexOf(id) } : { pinned: false }
    const folder = (id: string): { unpacked?: { path: string } } =>
      unpacked[id] === undefined ? {} : { unpacked: { path: unpacked[id]!.path } }

    const loaded = this.session.extensions.getAllExtensions().map((extension) => {
      const manifest = extension.manifest
      return {
        id: extension.id,
        name: extension.name,
        version: extension.version,
        description: manifest.description ?? '',
        enabled: true,
        hasOptions: optionsPage(manifest) !== undefined,
        fromStore: unpacked[extension.id] === undefined,
        ...position(extension.id),
        ...folder(extension.id)
      }
    })

    const off = Object.entries(disabled).map(([id, record]) => ({
      id,
      name: record.name,
      version: record.version,
      description: record.description,
      enabled: false,
      hasOptions: false,
      fromStore: unpacked[id] === undefined,
      ...(existsSync(join(record.path, 'manifest.json')) ? {} : { missingFiles: true }),
      ...position(id),
      ...folder(id)
    }))

    const notLoaded = Object.entries(unpacked)
      .filter(([id]) => !(id in disabled) && this.loaded(id) === undefined)
      .map(([id, record]) => ({
        id,
        name: record.name,
        version: record.version,
        description: record.description,
        enabled: false,
        hasOptions: false,
        fromStore: false,
        ...(existsSync(join(record.path, 'manifest.json')) ? {} : { missingFiles: true }),
        ...position(id),
        ...folder(id)
      }))

    const all = [...loaded, ...off, ...notLoaded]
    return all.sort((a, b) => {
      const byPin = Number(b.pinned) - Number(a.pinned)
      if (byPin !== 0) return byPin
      if (a.pinned && b.pinned) return (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0)
      return a.name.localeCompare(b.name)
    })
  }

  /** The same rows, with what chrome.management needs (its manifest and options url). */
  managedRows(): ManagedRow[] {
    const byId = new Map(this.session.extensions.getAllExtensions().map((extension) => [extension.id, extension]))
    return this.list().map((row) => {
      const extension = byId.get(row.id)
      return extension === undefined
        ? row
        : { ...row, manifest: extension.manifest, optionsUrl: this.optionsUrl(row.id) }
    })
  }

  /**
   * Turn one on or off. On: loaded again from the recorded path, which is the folder it had. Off:
   * unloaded, with its path and what it was written down first, so a restart can turn it back on.
   */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const { disabled, unpacked } = this.saved()
    if (enabled) {
      const record = unpacked[id] ?? disabled[id]
      if (record === undefined || this.loaded(id) !== undefined) return
      if (!existsSync(join(record.path, 'manifest.json'))) throw new MissingFilesError(record.name)
      const extension = await this.session.extensions.loadExtension(record.path)
      const { [id]: _turnOff, ...rest } = disabled
      this.update({ disabled: rest })
      if (unpacked[id] !== undefined) this.rememberUnpacked(extension, record.path, id)
      return
    }
    const extension = this.loaded(id)
    if (extension === undefined) return
    this.session.extensions.removeExtension(id)
    this.update({
      disabled: {
        ...disabled,
        [id]: {
          path: extension.path,
          name: extension.name,
          version: extension.version,
          description: extension.manifest.description ?? ''
        }
      }
    })
  }

  /** Pinned to the toolbar, in the order pinned. */
  setPinned(id: string, pinned: boolean): void {
    const rest = this.saved().pinned.filter((other) => other !== id)
    this.update({ pinned: pinned ? [...rest, id] : rest })
  }

  /** Pin this list first, in this order (an import: as the browser they came from had them). */
  pinFirst(ids: readonly string[]): void {
    const kept = this.saved().pinned.filter((id) => !ids.includes(id))
    this.update({ pinned: [...ids, ...kept] })
  }

  /** It was installed again (its files had gone): the record of it as turned off is stale. */
  reinstalled(id: string): void {
    const { [id]: _off, ...rest } = this.saved().disabled
    this.update({ disabled: rest })
  }

  /**
   * Remove it: unloaded if it is loaded, forgotten here, and - when the store installed it - its
   * folder deleted. A folder the user loaded unpacked is theirs and stays: their next Load unpacked
   * finds it, with their edits.
   */
  async uninstall(id: string): Promise<void> {
    const { disabled, unpacked, pinned, granted } = this.saved()
    const folder = unpacked[id]
    if (folder === undefined && this.options.removeStorePackage !== undefined) {
      // A store install: its folder is the library's to delete, which is why it is injected.
      try {
        await this.options.removeStorePackage(id)
      } catch (error) {
        // The record still goes: an extension that cannot be deleted must not stay in the list
        // pretending it can be turned back on.
        console.warn(`[extensions] ${id}: its package could not be removed`, error)
      }
    }
    // Unloaded whatever removed it, and whether or not deleting its files worked: the session must
    // not keep answering for an extension the list no longer has.
    if (this.loaded(id) !== undefined) this.session.extensions.removeExtension(id)
    const { [id]: _off, ...withoutOff } = disabled
    const { [id]: _folder, ...withoutFolder } = unpacked
    const { [id]: _granted, ...withoutGranted } = granted
    this.update({ disabled: withoutOff, unpacked: withoutFolder, pinned: pinned.filter((other) => other !== id), granted: withoutGranted })
    this.options.removed?.(id)
  }

  /** Whether it is installed here: on, turned off, or loaded unpacked. */
  has(id: string): boolean {
    const { disabled, unpacked } = this.saved()
    return this.loaded(id) !== undefined || id in disabled || id in unpacked
  }


  /** Optional permissions the user allowed for one extension. */
  granted(id: string): PermissionSet {
    return this.saved().granted[id] ?? EMPTY_SET
  }

  /** Persist an extension's optional grants; empty removes the record. */
  setGranted(id: string, granted: PermissionSet): void {
    const next = { ...this.saved().granted }
    if (isEmpty(granted)) delete next[id]
    else next[id] = granted
    this.update({ granted: next })
  }

  /** Where an extension's files are, loaded or remembered, for loading into another profile session. */
  loadedPath(id: string): string | null {
    return this.loaded(id)?.path ?? this.unpackedPath(id) ?? this.folderOf(id)
  }

  /** The folder it is loaded from, if the user loaded it unpacked. */
  unpackedPath(id: string): string | null {
    return this.saved().unpacked[id]?.path ?? null
  }

  /** The folder of one that is not loaded (turned off, or not loading), to read its manifest. */
  folderOf(id: string): string | null {
    if (this.loaded(id) !== undefined) return null
    const { unpacked, disabled } = this.saved()
    return unpacked[id]?.path ?? disabled[id]?.path ?? null
  }

  /** The id of the extension loaded from this folder, if one is. */
  unpackedAt(path: string): string | null {
    return Object.entries(this.saved().unpacked).find(([, record]) => record.path === path)?.[0] ?? null
  }

  /** The record of it as turned off (where it is, what it was), if the user turned it off. */
  turnedOff(id: string): UnpackedRecord | undefined {
    return this.saved().disabled[id]
  }

  /**
   * A key for a package that came without one, kept by extension name: the same package installed
   * again is the same extension, with its data and its pin.
   */
  keyFor(name: string, make: () => string): string {
    const { keys } = this.saved()
    const key = keys[name] ?? make()
    if (keys[name] === undefined) this.update({ keys: { ...keys, [name]: key } })
    return key
  }

  /**
   * It is loaded from a folder of the user's (Load unpacked, a reload): recorded so the next start
   * loads it from there. `was`: the id it had, when a reload produced another (a key was added).
   */
  rememberUnpacked(extension: LoadedExtension, path: string, was?: string): void {
    const { unpacked, pinned, disabled } = this.saved()
    const { [was ?? extension.id]: _old, ...rest } = unpacked
    const { [extension.id]: _off, ...on } = disabled
    this.update({
      unpacked: {
        ...rest,
        [extension.id]: {
          path,
          name: extension.name,
          version: extension.version,
          description: extension.manifest.description ?? ''
        }
      },
      disabled: on,
      pinned:
        was !== undefined && was !== extension.id
          ? pinned.map((id) => (id === was ? extension.id : id))
          : pinned
    })
  }

  /** A turned-off folder's record, read again (a reload of one that is off: it stays off). */
  refreshDisabled(
    id: string,
    about: { name: string; version: string; description: string }
  ): void {
    const { disabled, unpacked } = this.saved()
    this.update({
      ...(disabled[id] === undefined ? {} : { disabled: { ...disabled, [id]: { ...disabled[id]!, ...about } } }),
      ...(unpacked[id] === undefined ? {} : { unpacked: { ...unpacked, [id]: { ...unpacked[id]!, ...about } } })
    })
  }

  /** Its options page as a url to open in a tab; null when it is not loaded or declares none. */
  optionsUrl(id: string): string | null {
    const extension = this.loaded(id)
    if (extension === undefined) return null
    const page = optionsPage(extension.manifest)
    return page === undefined ? null : new URL(page, extension.url).toString()
  }
}
