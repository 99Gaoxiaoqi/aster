/**
 * The link-address pill: a small transparent view over the foot of the page.
 *
 * Why a view and not a DOM element: a tab is a `WebContentsView`, a native layer above the window's DOM,
 * so anything the renderer draws over the page's rectangle is painted underneath it. Chrome's status
 * bubble is exactly that rectangle, and this is the only way to put it on top.
 *
 * The view cannot pass a click through. That single fact shapes everything here: the pill is placed clear
 * of the pointer, moves to the opposite corner when the pointer comes near (or into it), and disappears
 * when no position is clear. Hiding it is always better than covering the link the person is about to
 * press.
 *
 * All coordinates passed in and out are the window content's, matching `WebContentsView#setBounds`.
 */
import { BrowserWindow, WebContentsView, screen } from 'electron'

import { LINK_STATUS, linkStatusText, placeLinkStatus, type LinkStatusPoint } from '../shared/link-status'
import type { Rect } from '../shared/types'

/** A page whose address the pill draws, and the address itself. */
interface WatchedPage {
  target: string
}

/**
 * The overlay document. It has no bridge and no network: one pill, one span, and two globals the main
 * process calls. Its colours follow the OS scheme, as the shell does before any setting is applied.
 */
const OVERLAY_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; }
  body { font: 12px system-ui, -apple-system, "Segoe UI", sans-serif; }
  #pill {
    display: flex; align-items: center; box-sizing: border-box; height: ${LINK_STATUS.pillHeight}px;
    margin: ${LINK_STATUS.shadowRoom}px; padding: 0 ${LINK_STATUS.textInset}px;
    border-radius: 8px; background: Canvas; color: CanvasText;
    box-shadow: 0 2px 10px color-mix(in srgb, CanvasText 22%, transparent);
    border: 1px solid color-mix(in srgb, CanvasText 12%, transparent);
  }
  @media (prefers-color-scheme: dark) {
    #pill { background: Canvas; color: CanvasText; border-color: color-mix(in srgb, CanvasText 22%, transparent); }
  }
  #text { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: ltr; }
</style></head>
<body><div id="pill"><span id="text"></span></div>
<script>
  window.setAddress = (value) => {
    const text = document.getElementById('text')
    text.textContent = value
    return Math.ceil(text.scrollWidth)
  }
  window.clearAddress = () => { document.getElementById('text').textContent = '' }
</script></body></html>`

const overlayUrl = (): string => 'data:text/html;charset=utf-8,' + encodeURIComponent(OVERLAY_HTML)

export class LinkStatusView {
  private readonly view: WebContentsView
  /** Each page's link, as last reported. A page says '' when the pointer leaves it. */
  private readonly pages = new WeakMap<Electron.WebContents, WatchedPage>()
  private source: Electron.WebContents | null = null
  private text: string | null = null
  /** The width the words need, once the overlay has measured them. */
  private wordsWidth: number | null = null
  private widened = false
  private covered = false
  private appearTimer: NodeJS.Timeout | undefined
  private stayTimer: NodeJS.Timeout | undefined
  private widenTimer: NodeJS.Timeout | undefined
  private ready: Promise<void> | undefined
  private disposed = false

  constructor(
    private readonly win: BrowserWindow,
    /** The box of the page one webContents fills, or null when it is not on screen. */
    private readonly areaFor: (contents: Electron.WebContents) => Rect | null,
    /** Where the pill goes when it has to give the keyboard back (a click landed on it). */
    private readonly returnFocus: () => void
  ) {
    this.view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
    })
    this.view.setBackgroundColor('#00000000') // colour-literal:ok #00000000 a transparent view, not a surface
    this.view.setBorderRadius(0)
    this.win.contentView.addChildView(this.view)
    this.view.setVisible(false)
    this.view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    this.view.webContents.on('focus', () => this.returnFocus())
    // The pointer can land on the pill before the page has told us it left the link: the overlay gets the
    // move events while it is under the pointer, and must trigger the same re-placement the page would.
    this.view.webContents.on('input-event', (_event, input) => {
      if (input.type === 'mouseMove' || input.type === 'mouseEnter' || input.type === 'mouseLeave') this.place()
    })
    this.fit(0, 0, 1, 1)
  }

  /** Listen to one page. Safe to call once per webContents; a closed tab needs nothing. */
  watch(contents: Electron.WebContents): void {
    contents.on('update-target-url', (_event, url: string) => this.target(contents, url))
    contents.on('input-event', (_event, input) => {
      if (input.type === 'mouseMove' || input.type === 'mouseEnter' || input.type === 'mouseLeave') this.pointer(contents)
    })
    const clear = (): void => this.target(contents, '')
    contents.on('did-navigate', clear)
    contents.on('did-navigate-in-page', clear)
    contents.on('render-process-gone', clear)
    contents.once('destroyed', clear)
  }

  /** A page reports the link under its pointer or keyboard focus; '' means none. */
  target(contents: Electron.WebContents, url: string): void {
    if (this.disposed) return
    if (url === '') this.pages.delete(contents)
    else this.pages.set(contents, { target: url })
    if (url !== '') this.source = contents
    else if (this.source === contents) this.source = null
    if (contents === this.source || url === '') this.refresh()
  }

  /**
   * The pointer moved in one of the window's pages (or on the pill).
   *
   * Moving into the pill after all - faster than the page could report it - is the case that would take a
   * click: it re-places immediately, and the placement clears the pointer or hides the pill.
   */
  pointer(contents: Electron.WebContents): void {
    if (this.disposed) return
    if (contents === this.view.webContents) {
      this.place()
      return
    }
    if (contents !== this.source) {
      if (this.source === null && !this.pages.has(contents)) return
      this.source = this.pages.has(contents) ? contents : null
      this.refresh()
      return
    }
    if (this.view.getVisible()) this.place()
  }

  /** Aster's own dialog or palette came up over the page, or went away. */
  setCovered(covered: boolean): void {
    this.covered = covered
    this.refresh()
  }

  /** The page was laid out again: follow it, or stay where it now is. */
  relayout(): void {
    if (this.disposed || this.source === null) return
    this.refresh()
    if (this.view.getVisible()) this.place()
  }

  /** Put the pill back on top after a page view was added over it. */
  raise(): void {
    if (this.disposed || !this.view.getVisible()) return
    this.win.contentView.addChildView(this.view)
  }

  /** One page is hidden or shown (a tab changed). */
  pageChanged(): void {
    if (this.disposed) return
    if (this.source !== null && this.source.isDestroyed()) this.source = null
    if (this.source === null) {
      this.refresh()
      return
    }
    if (this.view.getVisible()) this.place()
  }

  destroy(): void {
    if (this.disposed) return
    this.disposed = true
    clearTimeout(this.appearTimer)
    clearTimeout(this.stayTimer)
    clearTimeout(this.widenTimer)
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(this.view)
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close()
  }

  /** What the pill should show right now, if anything. */
  private wanted(): string | null {
    if (this.source === null || this.source.isDestroyed() || this.covered) return null
    const page = this.pages.get(this.source)
    if (page === undefined || this.areaFor(this.source) === null) return null
    return linkStatusText(page.target)
  }

  /**
   * The state machine after any fact changed: target, pointer, layout, coverage.
   *
   * A link gone hides after a short beat, because moving along a row of links produces a gap between
   * every pair and a pill that blinked on each gap would be unreadable. A covered page hides at once -
   * there is nothing to describe under a dialog.
   */
  private refresh(): void {
    if (this.disposed || this.win.isDestroyed()) return
    const text = this.wanted()
    clearTimeout(this.appearTimer)
    if (text === null) {
      if (this.covered || this.source === null || this.areaFor(this.source) === null) this.drop()
      else this.stayTimer ??= setTimeout(() => this.drop(), LINK_STATUS.stayAfterMs)
      return
    }
    clearTimeout(this.stayTimer)
    this.stayTimer = undefined
    if (this.text === text && this.wordsWidth !== null) {
      this.place()
      return
    }
    this.appearTimer = setTimeout(() => this.show(text), LINK_STATUS.appearAfterMs)
  }

  private show(text: string): void {
    if (this.disposed || this.win.isDestroyed()) return
    this.text = text
    this.wordsWidth = null
    this.widened = false
    clearTimeout(this.widenTimer)
    this.widenTimer = setTimeout(() => {
      this.widened = true
      this.place()
    }, LINK_STATUS.widenAfterMs)
    void this.overlayReady().then(() => {
      if (this.disposed || this.text !== text || this.view.webContents.isDestroyed()) return
      void this.view.webContents
        .executeJavaScript(`window.setAddress(${JSON.stringify(text)})`, true)
        .then((measured: unknown) => {
          if (this.disposed || this.text !== text || typeof measured !== 'number' || !Number.isFinite(measured)) return
          this.wordsWidth = Math.ceil(measured) + 2 * LINK_STATUS.textInset + 1
          this.place()
        })
        .catch(() => undefined)
    })
  }

  private place(): void {
    if (this.disposed || this.win.isDestroyed()) return
    const area = this.source === null ? null : this.areaFor(this.source)
    if (area === null || this.source === null || this.wordsWidth === null || this.covered || this.text === null) {
      if (this.view.getVisible() && this.underPointer()) this.hide()
      return
    }
    const box = placeLinkStatus({
      area,
      width: this.wordsWidth,
      widened: this.widened,
      pointer: this.pointerPosition()
    })
    if (box === null) {
      this.hide()
      return
    }
    this.fit(box.x, box.y, box.width, box.height, true)
    this.raise()
  }

  private hide(): void {
    this.view.setVisible(false)
  }

  private drop(): void {
    clearTimeout(this.appearTimer)
    clearTimeout(this.widenTimer)
    this.appearTimer = undefined
    this.widenTimer = undefined
    this.widened = false
    this.hide()
  }

  private fit(x: number, y: number, width: number, height: number, visible = false): void {
    if (this.win.isDestroyed()) return
    this.view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) })
    this.view.setVisible(visible)
  }

  private underPointer(): boolean {
    const bounds = this.view.getBounds()
    const pointer = this.pointerPosition()
    return (
      pointer !== null &&
      pointer.x >= bounds.x &&
      pointer.x < bounds.x + bounds.width &&
      pointer.y >= bounds.y &&
      pointer.y < bounds.y + bounds.height
    )
  }

  /** The real pointer, not the page's synthetic one: an agent's click must not move the pill. */
  private pointerPosition(): LinkStatusPoint | null {
    if (this.win.isDestroyed()) return null
    const at = screen.getCursorScreenPoint()
    const content = this.win.getContentBounds()
    return { x: at.x - content.x, y: at.y - content.y }
  }

  private overlayReady(): Promise<void> {
    if (this.ready !== undefined) return this.ready
    const { promise, resolve } = Promise.withResolvers<void>()
    const contents = this.view.webContents
    if (contents.isDestroyed()) resolve()
    else {
      contents.once('did-finish-load', resolve)
      void contents.loadURL(overlayUrl()).catch(resolve)
    }
    this.ready = promise
    return promise
  }
}
