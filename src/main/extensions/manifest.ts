/**
 * What an extension's manifest must say before anything is loaded, and how a package is named.
 *
 * Pure: text in, a manifest or a reason out. The install path (files on disk, a session, a dialog)
 * is `install.ts`; this file is what a test can run without any of those.
 */
import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { ExtensionInstallCode } from '../../shared/extensions'
import { isEmpty, permissionSet, type PermissionSet } from '../../shared/extension-permissions'

import { extensionId } from './crx'

/** The manifest fields this app reads. Chrome's own type covers the rest. */
/**
 * The manifest fields this app reads. Every optional field admits `undefined` explicitly so Chrome's
 * own `runtime.Manifest` (whose optional properties are `T | undefined`) is assignable here: the two
 * shapes describe the same JSON, and a cast between them would be a claim nobody checks.
 */
export interface LocalManifest {
  manifest_version?: number | undefined
  name?: string | undefined
  version?: string | undefined
  description?: string | undefined
  key?: string | undefined
  default_locale?: string | undefined
  icons?: Record<string, string> | undefined
  permissions?: string[] | undefined
  optional_permissions?: string[] | undefined
  host_permissions?: string[] | undefined
  optional_host_permissions?: string[] | undefined
  content_scripts?: Array<{ matches?: string[] | undefined }> | undefined
  options_ui?: { page?: string | undefined } | undefined
  options_page?: string | undefined
  [field: string]: unknown
}

export type ManifestProblem = Extract<
  ExtensionInstallCode,
  'no-manifest' | 'bad-manifest' | 'no-version' | 'manifest-v2'
>

/**
 * A manifest.json's text (null: there is none) read and checked.
 *
 * Manifest V2 is refused rather than loaded: Chromium no longer runs it, and loading one on an
 * engine that half-supports it produces a broken extension instead of a message.
 */
export const checkManifest = (
  text: string | null
): { manifest: LocalManifest } | { problem: ManifestProblem } => {
  if (text === null) return { problem: 'no-manifest' }
  let parsed: unknown
  try {
    // A UTF-8 BOM is not corruption; JSON.parse refuses it, so it is dropped first.
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { problem: 'bad-manifest' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { problem: 'bad-manifest' }
  }
  const manifest = parsed as LocalManifest
  if (typeof manifest.version !== 'string' || manifest.version === '') return { problem: 'no-version' }
  // A manifest with no `manifest_version` is V1/V2's, as Chrome reads it.
  if ((typeof manifest.manifest_version === 'number' ? manifest.manifest_version : 2) < 3) {
    return { problem: 'manifest-v2' }
  }
  return { manifest }
}

/**
 * Where a zip's extension is, from the names inside it: `''` when `manifest.json` is at the root,
 * `'folder/'` when it sits inside one top-level folder (what zipping a folder produces), else null.
 */
export const manifestRoot = (names: readonly string[]): string | null => {
  const files = names.map((name) => name.replace(/\\/g, '/').replace(/^\/+/, ''))
  if (files.includes('manifest.json')) return ''
  const tops = new Set(files.filter(Boolean).map((name) => name.split('/')[0] ?? ''))
  // macOS's Archive Utility adds a __MACOSX folder beside the real one.
  tops.delete('__MACOSX')
  if (tops.size !== 1) return null
  const [top] = tops
  return top !== undefined && files.includes(`${top}/manifest.json`) ? `${top}/` : null
}

/**
 * A key for a package that arrived without one (a .zip of an extension's folder).
 *
 * Chrome derives an extension's id from this key, so a package installed twice with the same key is
 * the same extension. Without one, every install would be a new id and its data would be orphaned.
 */
export const generateKey = (): string => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
}

/** A manifest's text in its default language: `__MSG_name__` looked up in its messages file. */
export const localizedText = (text: string, messages: unknown): string => {
  const key = /^__MSG_(\w+)__$/.exec(text)?.[1]
  if (key === undefined || messages === null || typeof messages !== 'object') return text
  // Message names are case-insensitive in Chrome's format.
  const found = Object.entries(messages).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1]
  const message = (found as { message?: unknown } | undefined)?.message
  return typeof message === 'string' && message !== '' ? message : text
}

/** An unpacked extension's folder is there (its manifest, which loading reads first). */
export const hasFiles = (path: string): boolean => existsSync(join(path, 'manifest.json'))

/** Where a loaded extension's options page is, if it declares one. */
export const optionsPage = (manifest: LocalManifest): string | undefined =>
  manifest.options_ui?.page ?? manifest.options_page

/** An id from a manifest's `key` (base64 SubjectPublicKeyInfo), or null when it does not decode. */
export const idOfKey = (key: string): string | null => {
  try {
    const bytes = Buffer.from(key, 'base64')
    // An RSA SubjectPublicKeyInfo is hundreds of bytes; anything short is text that happened to
    // decode, and deriving an id from it would name an extension nobody can install.
    return bytes.length < 64 ? null : extensionId(bytes)
  } catch {
    return null
  }
}

/** A folder's record: where it is, and what it was when last loaded (shown if it later goes). */
export interface UnpackedRecord {
  path: string
  name: string
  version: string
  description: string
}

/** The shape of `extensions.json`: what the user turned off, loaded unpacked, or pinned. */
export interface SavedExtensions {
  pinned: string[]
  /** Turned off: unloaded, remembered here so it can be loaded again. */
  disabled: Record<string, UnpackedRecord>
  /** Folders loaded in place, by id: loaded again at every start. */
  unpacked: Record<string, UnpackedRecord>
  /** Keys made for packages that came without one, by extension name, so a reinstall keeps its id. */
  keys: Record<string, string>
  /** Optional permissions the user allowed, by extension id. */
  granted: Record<string, PermissionSet>
}

export const EMPTY_EXTENSIONS: SavedExtensions = { pinned: [], disabled: {}, unpacked: {}, keys: {}, granted: {} }

/**
 * A file as saved (possibly by a hand edit or an older version): what it lacks, or holds in the
 * wrong shape, becomes the default. Never throws: a broken preferences file must not stop the app,
 * and the read layer (`store-file.ts`) has already kept a copy of anything unparseable.
 */
export const savedExtensions = (parsed: unknown): SavedExtensions => {
  const source = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  const record = (value: unknown): Record<string, UnpackedRecord> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
    const out: Record<string, UnpackedRecord> = {}
    for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === null || typeof entry !== 'object') continue
      const row = entry as Record<string, unknown>
      if (typeof row.path !== 'string' || row.path === '') continue
      out[id] = {
        path: row.path,
        name: typeof row.name === 'string' ? row.name : id,
        version: typeof row.version === 'string' ? row.version : '',
        description: typeof row.description === 'string' ? row.description : ''
      }
    }
    return out
  }
  const keys = (value: unknown): Record<string, string> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''
      )
    )
  }
  const granted = (value: unknown): Record<string, PermissionSet> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
    const out: Record<string, PermissionSet> = {}
    for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
      const set = permissionSet(entry)
      if (!isEmpty(set)) out[id] = set
    }
    return out
  }
  return {
    pinned: Array.isArray(source.pinned)
      ? source.pinned.filter((id): id is string => typeof id === 'string' && id !== '')
      : [],
    disabled: record(source.disabled),
    unpacked: record(source.unpacked),
    keys: keys(source.keys),
    granted: granted(source.granted)
  }
}
