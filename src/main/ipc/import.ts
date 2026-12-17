/**
 * The browser-import IPC family: detect other browsers, preview a profile, run the import.
 *
 * Owns: `aster:import:*` - three channels. Detection and preview run in the Node worker so opening
 * Welcome never blocks on another browser's Local State; the run is one at a time, and a second
 * request answers `busy` rather than copying extension data and cookies over the first.
 *
 * Why these two fields come through the door:
 *   importSourceRoot  the root's "where does this browser keep its profiles" - it reads the filesystem
 *                     and the platform, and the root is where the catalogue is applied
 *   importHost        a module-level const built over the root's stores (profiles, spaces, suggestions);
 *                     a copy here would be a second host
 *
 * Why the rest are leaf imports: `runImportTask` / `acquireImport` / `ImportCoordinator` /
 * `isImportSourceId` / `importRequestOf` / `DEFAULT_PROFILE_ID` are module-level leaves with no root
 * state - the same shape as `megabytes` in `data-counts.ts`.
 *
 * Registration: called from inside `registerIpc()` where these three handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import { ImportCoordinator, type ImportHost } from '../import/coordinator'
import { acquireImport, importRequestOf, isImportSourceId } from '../import/run'
import { runImportTask } from '../import/worker-client'
import type { ImportSourceId } from '../../shared/import'

export interface ImportIpcDeps {
  /** Where a browser keeps its profiles, or null when it is not installed. */
  importSourceRoot: (id: ImportSourceId) => string | null
  /** The host object the coordinator drives. */
  importHost: () => ImportHost
}

export function registerImportIpc(deps: ImportIpcDeps): void {
handleIpc('aster:import:sources', ['shell'], () => runImportTask({ type: 'sources' }))

handleIpc('aster:import:preview', ['shell'], (_event, choice: unknown) => {
  if (typeof choice !== 'object' || choice === null) return null
  if (!('sourceId' in choice) || !isImportSourceId(choice.sourceId)) return null
  if (!('profileDir' in choice) || typeof choice.profileDir !== 'string') return null
  const dir = choice.profileDir
  if (dir === '' || dir === '.' || dir === '..' || /[\\/:]/.test(dir)) return null
  const sourceRoot = deps.importSourceRoot(choice.sourceId)
  if (sourceRoot === null) return null
  return runImportTask({ type: 'preview', sourceRoot, profileDir: dir })
})

handleIpc('aster:import:run', ['shell'], async (_event, raw: unknown) => {
  const request = importRequestOf(raw, DEFAULT_PROFILE_ID)
  if (request === null) return { status: 'refused' as const, message: '导入请求不完整。' }
  const release = acquireImport()
  if (release === null) {
    return { status: 'busy' as const, message: '已经有一个导入在进行，等它完成后再试。' }
  }
  try {
    const result = await new ImportCoordinator(deps.importHost()).run(request)
    return { status: 'done' as const, result }
  } catch (error) {
    return {
      status: 'refused' as const,
      message: error instanceof Error ? error.message : String(error)
    }
  } finally {
    release()
  }
})
}
