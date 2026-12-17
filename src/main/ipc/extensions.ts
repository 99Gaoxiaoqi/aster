/**
 * The extensions IPC family: the extension surface the shell can call.
 *
 * Owns: `aster:extensions:*` - one state shape for every call (a mutation returns the state it produced,
 * never void), the toolbar projection (which tab the buttons act on, which pinned extensions have an
 * action, which partition their icons live in), and the install/uninstall/reload/options entry points,
 * all of which go through `extensionInstallTarget` so a prompt and its failure report happen once.
 *
 * Does not own: the extension library and its host (`extensions/manager.ts`, `host.ts`, `install.ts`);
 * `setUpExtensions`, which stays in the composition root and gets its own batch; and the extension
 * **state machine** - `extensionState`, `askExtensionPrompt`, `settleExtensionPrompt` and
 * `broadcastExtensionState` still live in the root because they close over `activeExtensionPrompt`,
 * `installingExtension` and `pendingExtensionPrompts`. That trio is the next candidate
 * (`ipc/extensions/state.ts`); this file only asks for the answers.
 *
 * Why these eleven fields come through the door:
 *   extensions, browser, webSessionPartition   root `let`s assigned during bootstrap (profile-ready)
 *   extensionState, reportExtensionResult, settleExtensionPrompt
 *                                              they close over the root's prompt state; a second copy
 *                                              would be a second source of truth for "installing"
 *   extensionInstallTarget, pageSession         the one answer to "which session/context does an install
 *                                              use"; copying either one is how the two drift apart
 *   contextOfEvent, browserFor                  defined inside `registerIpc`; importing them would mean
 *                                              importing the composition root (a cycle)
 *   defaultSession                              `electronSession.defaultSession`, compared by identity
 * Imported directly: `pickFolder` / `pickPackage` / `loadUnpackedFolder` / `installPackageFile` /
 * `reloadUnpacked` (`extensions/install`) and `MissingFilesError` (`extensions/manager`) - leaf modules.
 *
 * `aster:extensions:testLoadFolder` is a hook, off unless `ASTER_TEST_HOOKS=1`, and it deliberately goes
 * through the same prompt and load path as the dialog: a hook that skipped the prompt would verify a
 * flow the product does not have.
 *
 * Registration: called from inside `registerIpc()`, in the same synchronous stretch as the first page
 * load - see the note at that call site. Handlers must exist before a renderer can invoke them.
 */

import { handleIpc } from '../ipc-handle'
import type { Session } from 'electron'

import type { ExtensionState, ExtensionResult } from '../../shared/extensions'
import type { BrowserManager } from '../browser-manager'
import { MissingFilesError, type ExtensionManager } from '../extensions/manager'
import {
  installPackageFile,
  loadUnpackedFolder,
  pickFolder,
  pickPackage,
  reloadUnpacked,
  type InstallTarget
} from '../extensions/install'

export interface ExtensionsIpcDeps {
  /** The extension manager, read per call: bootstrap assigns it and a profile switch may rebuild it. */
  extensions: () => ExtensionManager | null
  /** The process-wide primary manager; the toolbar handler reads the active tab through it. */
  browser: () => BrowserManager | null
  /** Which window an invoke came from - a private or Little window gets an empty toolbar. */
  contextOfEvent: (event: Electron.IpcMainInvokeEvent) => { readonly kind: string } | null
  /** The sending window's own manager, used by the options-page channel. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
  /** The browsing session extensions are attached to (and the one a window's pages live in). */
  pageSession: () => Session
  /** The split layout's web partition, or null when the shell's session holds the pages. */
  webSessionPartition: () => string | null
  /** Identity-compared against `pageSession()` to decide whether a partition has to be named. */
  defaultSession: Session
  /** The one state shape, produced by the root's prompt state machine. */
  extensionState: () => ExtensionState
  /** Install results reach the surface through one reporter, so a failure is never a bare void. */
  reportExtensionResult: (result: ExtensionResult) => void
  settleExtensionPrompt: (id: string, allowed: boolean) => void
  /**
   * Resolves the window/profile an install belongs to, reports the result, and answers with the state
   * it produced. Every install entry point goes through it, so the prompt and the failure report happen
   * once - and its answer is the state, which is why the channels below return it directly.
   */
  extensionInstallTarget: (work: (target: InstallTarget) => Promise<ExtensionResult>) => Promise<ExtensionState>
}

export function registerExtensionsIpc(deps: ExtensionsIpcDeps): void {
// Extensions: one state shape for every call, so the surface never reads a list from one moment and
// an error from another. A mutation returns the state it produced, not void.
handleIpc('aster:extensions:state', ['shell'], () => deps.extensionState())
// What the toolbar strip needs: the tab the buttons act on (a webContents id, which is what the
// library's <browser-action> element expects) and the pinned extensions in pin order.
handleIpc('aster:extensions:toolbar', ['shell'], (event) => {
  // Extensions are not visible in a private or Little window: the buttons would act on the primary
  // window's tab, which is a control for a page the person is not looking at.
  const context = deps.contextOfEvent(event)
  if (context !== null && context.kind !== 'regular') {
    return { tabId: -1, pinned: [], partition: null }
  }
  const active = deps.browser()?.activeTab() ?? null
  const contents = active === null ? null : deps.browser()?.webContentsOf(active.id) ?? null
  return {
    tabId: contents === null || contents.isDestroyed() ? -1 : contents.id,
    // Only extensions with a toolbar action have a button. Chrome shows nothing for one without an
    // `action`/`browser_action`; drawing an empty square would be a control that does not exist.
    pinned: (deps.extensions()?.list() ?? [])
      .filter((entry) => entry.pinned && entry.enabled)
      .filter((entry) => {
        const manifest = deps.pageSession().extensions.getExtension(entry.id)?.manifest
        return (
          manifest !== undefined &&
          (manifest.action !== undefined ||
            manifest.browser_action !== undefined ||
            manifest.page_action !== undefined)
        )
      })
      .map((entry) => entry.id),
    // Split layout: the shell's session holds no extension state, so the buttons must name the
    // partition the pages live in or their crx:// icons and clicks resolve to nothing.
    partition: deps.pageSession() === deps.defaultSession ? null : deps.webSessionPartition()
  }
})
handleIpc('aster:extensions:setEnabled', ['shell'], async (_event, id: string, enabled: boolean) => {
  try {
    await deps.extensions()?.setEnabled(id, enabled)
  } catch (error) {
    deps.reportExtensionResult({
      code: 'failed',
      detail: error instanceof MissingFilesError ? error.message : error instanceof Error ? error.message : String(error)
    })
  }
  return deps.extensionState()
})
handleIpc('aster:extensions:setPinned', ['shell'], (_event, id: string, pinned: boolean) => {
  deps.extensions()?.setPinned(id, pinned)
  return deps.extensionState()
})
handleIpc('aster:extensions:remove', ['shell'], async (_event, id: string) => {
  try {
    await deps.extensions()?.uninstall(id)
  } catch (error) {
    deps.reportExtensionResult({
      code: 'failed',
      detail: error instanceof Error ? error.message : String(error)
    })
  }
  return deps.extensionState()
})
handleIpc('aster:extensions:loadUnpacked', ['shell'], () =>
  deps.extensionInstallTarget(async (target) => {
    const folder = await pickFolder(target)
    return folder === null ? { code: 'cancelled' } : loadUnpackedFolder(target, folder)
  })
)
handleIpc('aster:extensions:installFile', ['shell'], () =>
  deps.extensionInstallTarget(async (target) => {
    const file = await pickPackage(target)
    return file === null ? { code: 'cancelled' } : installPackageFile(target, file)
  })
)
handleIpc('aster:extensions:reload', ['shell'], (_event, id: string) =>
  deps.extensionInstallTarget((target) => reloadUnpacked(target, id))
)
handleIpc('aster:extensions:openOptions', ['shell'], (event, id: string) => {
  const url = deps.extensions()?.optionsUrl(id) ?? null
  if (url === null) return null
  return deps.browserFor(event)?.createTab({ url, active: true }) ?? null
})
handleIpc('aster:extensions:answerPrompt', ['shell'], (_event, id: string, allowed: boolean) => {
  deps.settleExtensionPrompt(id, allowed)
  return deps.extensionState()
})
/**
 * Install a folder whose path was chosen by something other than the native dialog.
 *
 * A test hook, off unless ASTER_TEST_HOOKS=1, and it goes through the same prompt and the same load
 * path as the dialog: a hook that skipped the prompt would verify a flow the product does not have.
 */
handleIpc('aster:extensions:testLoadFolder', ['shell'], (_event, folder: string) => {
  if (process.env.ASTER_TEST_HOOKS !== '1') throw new Error('test hooks are off')
  return deps.extensionInstallTarget((target) => loadUnpackedFolder(target, folder))
})
}
