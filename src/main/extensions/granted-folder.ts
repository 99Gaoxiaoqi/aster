import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  grantsToWrite,
  sameSet,
  withGrants,
  writtenGrants,
  type PermissionSet
} from '../../shared/extension-permissions'
import { writeJsonFileAtomic } from '../store-file'

/**
 * What the user granted an extension, written into the manifest of a folder Aster keeps (a store
 * install or a package from a file: never a folder loaded unpacked). Electron decides what an
 * extension may reach (chrome.scripting, its pages' content, webRequest) from its manifest as it
 * loads, so a granted host is written in and the extension loaded again, as an update is.
 */
export async function writeGrants(folder: string, granted: PermissionSet): Promise<'none' | 'permissions' | 'hosts'> {
  const file = join(folder, 'manifest.json')
  const text = readFileSync(file, 'utf8')
  const manifest = JSON.parse(text.replace(/^\uFEFF/, '')) as Record<string, unknown>
  const before = writtenGrants(manifest)
  const next = grantsToWrite(manifest, granted)
  if (sameSet(before, next)) return 'none'
  writeJsonFileAtomic(file, withGrants(manifest, next), { indent: 2 })
  return sameSet({ permissions: [], origins: before.origins }, { permissions: [], origins: next.origins })
    ? 'permissions'
    : 'hosts'
}
