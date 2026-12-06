/**
 * Which of another browser's extensions can come over, and as what.
 *
 * Reading only: `Preferences` / `Secure Preferences` say which extensions the person installed, and each
 * installed copy's `manifest.json` says its name, version and manifest version. Component, default, OEM
 * and policy extensions are excluded, as are themes and hosted apps: those are part of the browser, not
 * something a person installed.
 *
 * Manifest V2 is named as its own reason rather than "failed": this build's Chromium no longer loads it
 * reliably, and the stores stopped offering it, so trying would produce a failure the person cannot fix.
 * An unpacked extension has no store id to install from and its folder is the developer's, not ours; it
 * is listed as unsupported, never copied.
 */
import type { SourceIo } from './sources'
import { readJsonText } from './json'

export interface SourceExtension {
  id: string
  name: string
  /** The installed version ("1.2.3"), when a manifest or the prefs name one. */
  version?: string
  /** The manifest's manifest_version, when known. */
  manifestVersion?: number
  /** On in the source browser. */
  enabled: boolean
  /** Where it came from; only a store install's files are copied. */
  location: 'store' | 'unpacked'
  /** The installed copy's absolute folder. Chromium names it `<version>_0`, so it is read, not rebuilt. */
  sourceFolder?: string
}

interface ExtensionManifest {
  name?: unknown
  version?: unknown
  manifest_version?: unknown
  theme?: unknown
  app?: unknown
  default_locale?: unknown
}

interface PreferencesExtension {
  location?: unknown
  state?: unknown
  disable_reasons?: unknown
  path?: unknown
  manifest?: ExtensionManifest
}

const INTERNAL_LOCATION = 1

const extensionSettings = (profileDir: string, io: SourceIo): Record<string, PreferencesExtension> => {
  const merged: Record<string, PreferencesExtension> = {}
  for (const file of ['Preferences', 'Secure Preferences']) {
    const parsed = readJsonText(io.readText(`${profileDir}\\${file}`))
    if (typeof parsed !== 'object' || parsed === null || !('extensions' in parsed)) continue
    const extensions = parsed.extensions
    if (typeof extensions !== 'object' || extensions === null || !('settings' in extensions)) continue
    const settings = extensions.settings
    if (typeof settings !== 'object' || settings === null) continue
    for (const [id, value] of Object.entries(settings)) {
      if (typeof value !== 'object' || value === null) continue
      merged[id] = { ...merged[id], ...value }
    }
  }
  return merged
}

const readManifest = (dir: string, io: SourceIo): ExtensionManifest | null => {
  const parsed = readJsonText(io.readText(`${dir}\\manifest.json`))
  if (typeof parsed !== 'object' || parsed === null) return null
  // A manifest is this shape by definition; the fields this module reads are checked where they are used.
  return parsed as ExtensionManifest
}

const compareVersions = (a: string, b: string): number => {
  const left = a.split(/[._]/).map(Number)
  const right = b.split(/[._]/).map(Number)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/** Whether the source's copy is newer than what is installed here (an update rather than a re-install). */
export const isNewerExtensionVersion = (incoming: string, installed: string): boolean =>
  compareVersions(incoming, installed) > 0

export const isExtensionVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^\d+(\.\d+){0,3}$/.test(value)

/** The newest installed copy (`Extensions/<id>/<version>`) that has a manifest. */
export const installedExtensionDir = (
  profileDir: string,
  id: string,
  io: SourceIo
): { dir: string; version: string } | null => {
  const root = `${profileDir}\\Extensions\\${id}`
  const versions = io
    .readdir(root)
    .filter((version) => io.exists(`${root}\\${version}\\manifest.json`))
    .sort((a, b) => compareVersions(b, a))
  const newest = versions[0]
  return newest === undefined ? null : { dir: `${root}\\${newest}`, version: newest.split('_')[0] ?? newest }
}

const localizedName = (dir: string | null, manifest: ExtensionManifest | null, io: SourceIo): string => {
  const raw = typeof manifest?.name === 'string' ? manifest.name : ''
  const messageName = /^__MSG_(.+)__$/.exec(raw)
  if (messageName === null) return raw
  if (dir === null) return ''
  const defaultLocale = typeof manifest?.default_locale === 'string' ? manifest.default_locale : undefined
  for (const locale of [defaultLocale, 'en', 'en_US'].filter((entry): entry is string => typeof entry === 'string')) {
    const messages = readJsonText(io.readText(`${dir}\\_locales\\${locale}\\messages.json`))
    if (typeof messages !== 'object' || messages === null) continue
    const wanted = (messageName[1] ?? '').toLowerCase()
    const entry = Object.entries(messages).find(([key]) => key.toLowerCase() === wanted)?.[1]
    if (typeof entry === 'object' && entry !== null && 'message' in entry && typeof entry.message === 'string') {
      if (entry.message !== '') return entry.message
    }
  }
  return ''
}

const isEnabled = (extension: PreferencesExtension): boolean => {
  const reasons = extension.disable_reasons
  const disabled = Array.isArray(reasons) ? reasons.length > 0 : Number(reasons ?? 0) !== 0
  return extension.state === undefined ? !disabled : Number(extension.state) === 1 && !disabled
}

/**
 * The extensions a person installed in `profileDir`, off or on, sorted by name.
 *
 * An entry that is not a 32-character extension id, a component/default/OEM install, or a theme/app is
 * not a person's extension and is left out rather than shown as unimportable.
 */
export const listSourceExtensions = (profileDir: string, io: SourceIo): SourceExtension[] => {
  const list: SourceExtension[] = []
  for (const [id, extension] of Object.entries(extensionSettings(profileDir, io))) {
    if (!/^[a-p]{32}$/.test(id)) continue
    const location = Number(extension.location)
    if (location !== INTERNAL_LOCATION) continue
    const installed = installedExtensionDir(profileDir, id, io)
    const manifest = installed === null ? (extension.manifest ?? null) : readManifest(installed.dir, io)
    if (manifest?.theme !== undefined || manifest?.app !== undefined) continue
    const name = localizedName(installed?.dir ?? null, manifest, io) || id
    const manifestVersion = Number(manifest?.manifest_version)
    const version = isExtensionVersion(manifest?.version) ? manifest.version : installed?.version
    list.push({
      id,
      name,
      enabled: isEnabled(extension),
      location: 'store',
      ...(Number.isFinite(manifestVersion) ? { manifestVersion } : {}),
      ...(version === undefined ? {} : { version }),
      ...(installed === null ? {} : { sourceFolder: installed.dir })
    })
  }
  return list.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * What an import does with one extension: already here, Manifest V2 (never tried), or copied from its
 * folder. `store` is kept in the union so a future store download can slot in without changing callers.
 */
export const planExtension = (
  extension: SourceExtension,
  installedIds: ReadonlySet<string>
): 'already' | 'mv2' | 'install' => {
  if (installedIds.has(extension.id)) return 'already'
  if (extension.manifestVersion !== undefined && extension.manifestVersion < 3) return 'mv2'
  return 'install'
}

/** An extension's own storage in a Chromium profile: chrome.storage (local/sync) and IndexedDB. */
export const extensionStorageFolders = (id: string): string[] => [
  `Local Extension Settings\\${id}`,
  `Sync Extension Settings\\${id}`,
  `IndexedDB\\chrome-extension_${id}_0.indexeddb.leveldb`,
  `IndexedDB\\chrome-extension_${id}_0.indexeddb.blob`
]
