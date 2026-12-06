/// <reference lib="dom" />
/**
 * The in-page translator's preload entry.
 *
 * Registered per session as a `frame` preload, not on a WebContents: a page's article is often in an
 * iframe, and `webPreferences.preload` only reaches the top document. Running in every frame is what
 * makes "translate this page" mean the page, not the frame that happened to be focused.
 *
 * The engine itself (`translate-page.ts`) accepts only http(s) documents, so an extension's frame or a
 * generated page exits before touching either its DOM or the IPC channel.
 */
import { ipcRenderer } from 'electron'
import { installPageTranslate } from './translate-page'

// The compiler has no DOM in this project; the preload itself does, and these two globals are the
// boundary where that is true. Named rather than cast inline so the assertion is visible once.
const globals = globalThis as unknown as { window?: Window; document?: Document }
const pageWindow = globals.window
const pageDocument = globals.document

if (pageWindow !== undefined && pageDocument !== undefined) {
  installPageTranslate({
    ipc: {
      send: (channel, payload) => ipcRenderer.send(channel, payload),
      invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
      on: (channel, listener) => {
        ipcRenderer.on(channel, (event, payload) => listener(event, payload))
      }
    },
    window: pageWindow,
    document: pageDocument
  })
}
