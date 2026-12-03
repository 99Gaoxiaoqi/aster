/**
 * Wiring Chrome-extension support into the browsing session: the library that answers `chrome.*`,
 * the store library that installs from the Chrome Web Store, and the tab bookkeeping between them
 * and this browser.
 *
 * Two things here are deliberate:
 *
 *   - **Only the browsing session gets this.** A private tab's session is created elsewhere and is
 *     never passed here, so no extension is loaded in it and none can see a private page. That is a
 *     privacy property, not a limitation: Chrome's incognito mode does not run extensions by default
 *     either, and this build offers no "allow in private" switch.
 *   - **The shim preload is registered before the library's.** The library's preload ends by freezing
 *     the `chrome` object; an API added after that cannot be added at all. `ExtensionShims.install`
 *     must therefore run first, and that ordering is the only thing about this file a future edit can
 *     silently break.
 */
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { installChromeWebStore, uninstallExtension } from 'electron-chrome-web-store'
import type { BaseWindow, BrowserWindow, Session, WebContents } from 'electron'

/** Mirrors electron-chrome-web-store's ExtensionInstallDetails (not exported by the package). */
interface ExtensionInstallDetails {
  id: string
  localizedName: string
  manifest: chrome.runtime.Manifest
  icon: Electron.NativeImage
  browserWindow?: Electron.BrowserWindow
  frame: Electron.WebFrameMain
}

/** Mirrors electron-chrome-web-store's InstallFailure (not exported by the package). */
interface InstallFailure {
  id: string
  localizedName: string
  result: string
  message?: string
  frame: Electron.WebFrameMain
}

import type { ExtensionPrompt, ExtensionResult } from '../../shared/extensions'

import type { ExtensionManager } from './manager'
import { manifestCapabilities } from './permissions'
import type { ExtensionShims } from './shims'

/** What the parent window of an extension popup should be, when it opened one. */
export interface ExtensionWire {
  session: Session
  extensionsPath: string
  manager: ExtensionManager
  shims: ExtensionShims
  /** Where the shim preload was built (`out/preload/extension-shims.js`). */
  shimPreload: string
  /** Asks the user before anything is installed. False is a refusal. */
  confirm: (prompt: ExtensionPrompt) => Promise<boolean>
  /** An install that failed, for the surface that can say why. */
  failed: (result: ExtensionResult) => void
  /** An install from the store the user allowed: it is downloading and unpacking now. */
  started: (id: string, name: string) => void
  /** `chrome.tabs.create`, answered by the browser's own tab strip. */
  createTab: (details: {
    url?: string
    windowId?: number
    active?: boolean
    index?: number
  }) => Promise<[WebContents, BaseWindow]>
  /** `chrome.tabs.update({active: true})`, and the library's own report of a switch. */
  selectTab: (tab: WebContents, window: BaseWindow) => void
  removeTab: (tab: WebContents, window: BaseWindow) => void
  /** The window that holds an extension tab, for popups and tab closures. */
  windowOf: (window: BaseWindow) => BrowserWindow | undefined
}

export const setupExtensionSupport = async (wire: ExtensionWire): Promise<ElectronChromeExtensions> => {
  // First: an API added after the library's preload runs would land on a frozen object.
  wire.shims.install(wire.shimPreload)

  const extensions = new ElectronChromeExtensions({
    // GPL-3.0 is the licence this build uses the library under (see the package's LICENSE.md).
    license: 'GPL-3.0',
    session: wire.session,
    async createTab(raw) {
      // Chrome's default for an extension without file access: no local files.
      if (raw.url !== undefined && /^file:/i.test(raw.url)) throw new Error('Extensions cannot open file URLs')
      return wire.createTab({
        ...(raw.url === undefined ? {} : { url: raw.url }),
        ...(typeof raw.windowId === 'number' ? { windowId: raw.windowId } : {}),
        ...(raw.active === undefined ? {} : { active: raw.active }),
        ...(raw.index === undefined ? {} : { index: raw.index })
      })
    },
    selectTab(tab, window) {
      // The library calls this for every switch it is told about; the tab is already in front then,
      // and activating it again would run the whole switch twice.
      wire.selectTab(tab, window)
    },
    removeTab(tab, window) {
      wire.removeTab(tab, window)
    },
    async createWindow() {
      throw new Error('Extensions cannot open new windows in Aster yet.')
    },
    removeWindow(window) {
      wire.windowOf(window)?.close()
    }
  })

  ElectronChromeExtensions.handleCRXProtocol(wire.session)

  await installChromeWebStore({
    session: wire.session,
    extensionsPath: wire.extensionsPath,
    autoUpdate: true,
    async beforeInstall(details: ExtensionInstallDetails) {
      // The store page decides whether to ask at all; when a click produces no install, the presence
      // or absence of this line is the difference between "the page never asked" and "we refused".
      console.log(`[extensions] store install: ${details.id} v${details.manifest.version ?? '?'}`)
      const capabilities = manifestCapabilities(details.manifest)
      // The store's listing sends the manifest's raw `__MSG_…__` when the description is localized;
      // showing a placeholder is worse than showing nothing.
      const description = details.manifest.description ?? ''
      const allowed = await wire.confirm({
        id: details.id,
        name: details.localizedName,
        version: details.manifest.version ?? '',
        description: /^__MSG_/.test(description) ? '' : description,
        permissions: capabilities.permissions,
        sites: capabilities.sites,
        source: 'store',
        ...(details.icon === undefined || details.icon.isEmpty() ? {} : { icon: details.icon.toDataURL() })
      })
      if (allowed) wire.started(details.id, details.localizedName)
      return { action: allowed ? 'allow' : 'deny' }
    },
    // The store page shows nothing when an install fails; this is where it is said.
    onInstallFailed(failure: InstallFailure) {
      wire.failed({
        code: 'failed',
        name: failure.localizedName,
        detail: failure.message === undefined || failure.message === '' ? failure.result : failure.message
      })
    }
  })

  // Turned-off extensions are unloaded after everything the store loads, and folders the user loaded
  // unpacked are loaded after that: both read the record the store's load has just filled in.
  wire.manager.applyDisabled()
  await wire.manager.loadUnpackedFolders()

  return extensions
}

/** The store library's own removal (it knows `<extensionsPath>/<id>`), injected into the manager. */
export const removeStorePackage =
  (session: Session, extensionsPath: string) =>
  async (id: string): Promise<void> => {
    await uninstallExtension(id, { session, extensionsPath })
  }
