/**
 * A package (.crx or .zip) read before it is installed: is the signature good, where is the manifest,
 * and what does the extension call itself?
 *
 * Pure: bytes in, a description or a reason out. Nothing is written here, so a file that is merely
 * being looked at cannot leave anything behind - and a test can check the answers against crafted
 * archives without a session or a disk.
 */
import type { ExtensionInstallCode } from '../../shared/extensions'

import { parseCrx } from './crx'
import { checkManifest, localizedText, manifestRoot, type LocalManifest } from './manifest'
import { entryData, readEntries, safeName, type ZipEntry } from './zip'

export interface PackageContents {
  kind: 'crx' | 'zip'
  /** The zip inside a CRX, or the .zip itself. */
  archive: Buffer
  /** A CRX's own key (base64); null for a zip, whose manifest or a generated key decides. */
  key: string | null
  /** A folder prefix inside the zip (`''` at its root). */
  root: string
  manifest: LocalManifest
  /** The name as Chrome shows it, with `__MSG_*__` resolved through the zip's messages file. */
  name: string
}

export type PackageProblem = { problem: Extract<ExtensionInstallCode, 'bad-package' | 'bad-signature' | 'no-manifest' | 'bad-manifest' | 'no-version' | 'manifest-v2'> }

const isCrx = (buffer: Buffer): boolean => buffer.toString('latin1', 0, 4) === 'Cr24'
const isZip = (buffer: Buffer): boolean => buffer.toString('latin1', 0, 2) === 'PK'

/** The entry whose safe name is exactly `path`, or undefined. */
const findEntry = (entries: readonly ZipEntry[], path: string): ZipEntry | undefined =>
  entries.find((entry) => safeName(entry.name) === path)

/** A zip's manifest.json, read without unpacking the rest of it. */
export const readPackage = (buffer: Buffer): PackageContents | PackageProblem => {
  let archive: Buffer
  let key: string | null
  if (isCrx(buffer)) {
    try {
      const crx = parseCrx(buffer)
      archive = crx.archive
      key = crx.publicKey.toString('base64')
    } catch (error) {
      // A damaged CRX3 and a CRX2 both look like this from outside; only the former is a signature
      // problem, and an old package is the more useful thing to say.
      const message = error instanceof Error ? error.message : String(error)
      return { problem: /CRX3|truncat/i.test(message) ? 'bad-package' : 'bad-signature' }
    }
  } else if (isZip(buffer)) {
    archive = buffer
    key = null
  } else {
    return { problem: 'bad-package' }
  }

  let entries: ZipEntry[]
  try {
    entries = readEntries(archive)
  } catch {
    return { problem: 'bad-package' }
  }
  const root = manifestRoot(entries.map((entry) => entry.name))
  if (root === null) return { problem: 'no-manifest' }
  const entry = findEntry(entries, `${root}manifest.json`)
  if (entry === undefined) return { problem: 'no-manifest' }
  // A manifest is a few KB. An entry that claims to be megabytes is a bomb, not a manifest.
  if (entry.size > 1024 * 1024) return { problem: 'bad-package' }
  let text: string
  try {
    text = entryData(archive, entry).toString('utf8')
  } catch {
    return { problem: 'bad-package' }
  }
  const checked = checkManifest(text)
  if ('problem' in checked) return { problem: checked.problem }
  const manifest = checked.manifest

  // The display name, its localized form when the manifest asks for one and the file is there.
  let name = manifest.name ?? ''
  if (name.startsWith('__MSG_') && manifest.default_locale !== undefined) {
    const messagesEntry = findEntry(
      entries,
      `${root}_locales/${manifest.default_locale}/messages.json`
    )
    if (messagesEntry !== undefined) {
      try {
        name = localizedText(name, JSON.parse(entryData(archive, messagesEntry).toString('utf8')))
      } catch {
        // A damaged messages file leaves the raw `__MSG_…__`; the manifest itself is still usable.
      }
    }
  }
  return { kind: isCrx(buffer) ? 'crx' : 'zip', archive, key, root, manifest, name }
}

