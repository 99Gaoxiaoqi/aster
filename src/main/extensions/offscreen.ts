/**
 * `chrome.offscreen`: one hidden extension page per extension, created on request and destroyed on
 * request or unload.
 *
 * A real page in the extension's own session, not a fake context: a document that cannot run the
 * extension's scripts would satisfy the promise and none of the use (DOM parsing, clipboard, audio).
 * The URL is restricted to the caller's own `chrome-extension://<id>/` prefix, because accepting an
 * arbitrary URL here would turn "offscreen document" into "hidden window on any site".
 */
import { BrowserWindow, type Session } from 'electron'

interface OffscreenDocument {
  window: BrowserWindow
  url: string
}

export class OffscreenDocuments {
  private readonly documents = new Map<string, OffscreenDocument>()

  constructor(private readonly session: Session) {}

  create(extensionId: string, rawUrl: string): void {
    if (this.documents.has(extensionId)) {
      throw new Error('Only a single offscreen document may be created.')
    }
    let url: URL
    try {
      url = new URL(rawUrl)
    } catch {
      throw new Error('Invalid URL')
    }
    if (url.protocol !== 'chrome-extension:' || url.hostname !== extensionId) {
      throw new Error('The offscreen document must be an extension page of the calling extension.')
    }
    const window = new BrowserWindow({
      show: false,
      // Never painted, but a window without a background is whatever the platform picks for a frame
      // that could flash before the extension's document loads.
      backgroundColor: '#bdd9fa', // colour-literal:ok #bdd9fa --backboard: same board as every other window
      webPreferences: {
        session: this.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    this.documents.set(extensionId, { window, url: rawUrl })
    window.webContents.once('destroyed', () => {
      // Closed by the page itself (window.close) or a crash: either way there is no document now.
      this.documents.delete(extensionId)
    })
    void window.loadURL(rawUrl).catch((error: unknown) => {
      console.warn(`[extensions] ${extensionId}: offscreen document failed to load`, error)
    })
  }

  close(extensionId: string): void {
    const document = this.documents.get(extensionId)
    if (document === undefined) return
    this.documents.delete(extensionId)
    if (!document.window.isDestroyed()) document.window.destroy()
  }

  has(extensionId: string): boolean {
    return this.documents.has(extensionId)
  }

  /** `chrome.runtime.getContexts`'s offscreen rows: the hidden documents this browser owns. */
  contexts(extensionId: string): Array<Record<string, unknown>> {
    const document = this.documents.get(extensionId)
    if (document === undefined) return []
    // Electron does not hand out an offscreen window's frame id; -1 is what Chrome uses for "no tab".
    return [
      {
        contextId: `offscreen:${extensionId}`,
        contextType: 'OFFSCREEN_DOCUMENT',
        documentId: `offscreen:${extensionId}`,
        documentOrigin: new URL(document.url).origin,
        documentUrl: document.url,
        frameId: 0,
        incognito: false,
        tabId: -1,
        windowId: -1
      }
    ]
  }
}
