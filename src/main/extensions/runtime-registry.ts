import type { BaseWindow, Session, WebContents } from 'electron'

import type { ExtensionTabSink } from '../browser-manager'
import type { ExtensionShims } from './shims'

interface ExtensionLibrary {
  addTab(contents: WebContents, window: BaseWindow): void
  removeTab(contents: WebContents): void
  selectTab(contents: WebContents): void
}

const libraries = new Map<Session, ExtensionLibrary>()
const shims = new Set<ExtensionShims>()
let routerInstalled = false

/** Register one session's extension library and shims with the browser's tab bookkeeping router. */
export function registerExtensionRuntime(
  session: Session,
  library: ExtensionLibrary,
  shim: ExtensionShims
): void {
  libraries.set(session, library)
  shims.add(shim)
}

/** Install one router so tabs from every profile reach the library of their own session. */
export function installExtensionTabRouter(setSink: (sink: ExtensionTabSink) => void): void {
  if (routerInstalled) return
  routerInstalled = true
  setSink({
    addTab: (contents, window) => libraries.get(contents.session)?.addTab(contents, window),
    removeTab: (contents) => libraries.get(contents.session)?.removeTab(contents),
    selectTab: (contents) => libraries.get(contents.session)?.selectTab(contents),
    tabClosed: () => {
      for (const shim of shims) shim.closedChanged()
    }
  })
}
