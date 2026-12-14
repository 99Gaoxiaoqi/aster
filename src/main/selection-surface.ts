/**
 * The selection bar and its result card, moved out of BrowserManager (#161).
 *
 * The surface owns the card's three pieces of state and asks the window for a narrow tab view; the
 * manager keeps the public method names and forwards to it, so selection-cards.ts and the IPC handler
 * read exactly as they did before the move.
 */

import { clipboard, session } from 'electron'
import type { BrowserWindow, WebContents } from 'electron'

import { placeSelectionCard } from '../shared/selection-card'
import type { SelectionRect } from '../shared/selection-protocol'
import type { SelectionWriteMode } from '../shared/selection-write'
import type { Rect } from '../shared/types'
import { selectionBarInstallScript, selectionBarWriteScript } from './selection-bar-script'
import {
  SelectionCardView,
  selectionCardUrl,
  type SelectionCardHost
} from './selection-card-view'
import { isTranslatablePage } from './translate'

/** Our own world for the selection bar, so the page cannot see or rewrite it. */
const SELECTION_WORLD = 1901

/** The narrow view of a tab the selection surface needs. */
export interface SelectionTab {
  readonly id: number
  readonly contents: WebContents
  bounds(): Rect
}

export interface SelectionHost {
  readonly window: BrowserWindow
  tab(id: number): SelectionTab | null
  activeId(): number | null
  contentBounds(): Rect | null
  pageHidden(): boolean
  pageArea(id: number): Rect | null
  focusActivePage(): void
  openTranslation(text: string): void
}

export interface SelectionCardHandle {
  readonly id: string
  close(): void
  reload(url: string): void
  relayout(rect: Rect): void
  setVisible(visible: boolean): void
}

export interface SelectionCardRequest {
  readonly id: string
  readonly tabId: number
  readonly rect: Rect
  readonly url: string
}

export type SelectionCardFactory = (
  host: SelectionCardHost,
  request: SelectionCardRequest
) => SelectionCardHandle

/**
 * The selection bar and its result card.
 *
 * Moved out of `BrowserManager` (#161). The class still owns the window and the tabs; this surface
 * owns only the card's three pieces of state and asks for a tab through the narrow host above.
 */
export class SelectionSurface {
  private card: SelectionCardHandle | null = null
  private parentId: number | null = null
  private anchor: SelectionRect | null = null

  constructor(
    private readonly host: SelectionHost,
    private readonly createCard: SelectionCardFactory = (host, request) =>
      new SelectionCardView(host, { ...request, session: session.defaultSession })
  ) {}

  /**
   * Puts the selection bar into every document a tab loads.
   *
   * Its own world, because the bar is our UI drawn over somebody else's page: in the main world the page's own
   * scripts could read it and rewrite it, and "the page changed our button" is not a bug we could diagnose from
   * a screenshot.
   *
   * A page whose CSP refuses the injection simply has no bar. That is the designed outcome, not a failure to
   * report: a half-drawn bar over someone else's content reads as "the page is broken".
   */
  install(tabId: number): void {
    const tab = this.host.tab(tabId)
    if (!tab || tab.contents.isDestroyed()) return
    const contents = tab.contents
    void contents
      .executeJavaScriptInIsolatedWorld(SELECTION_WORLD, [{ code: selectionBarInstallScript() }])
      .catch(() => undefined)
  }

  /** Runs the bar's action for the tab whose page reported it. */
  action(tabId: number, action: string, text: string): { ok: boolean; message?: string } {
    const tab = this.host.tab(tabId)
    if (!tab) return { ok: false, message: '标签已经关闭了' }
    if (action === 'copy') {
      clipboard.writeText(text)
      return { ok: true }
    }
    if (action === 'translate') {
      if (!tab.contents.isDestroyed() && isTranslatablePage(tab.contents.getURL())) {
        this.host.openTranslation(text)
      }
      return { ok: true }
    }
    return { ok: true }
  }

  /**
   * The card's rectangle, or null when the page is gone.
   *
   * The selection arrives in CSS pixels relative to the page's viewport; a `WebContentsView` is placed
   * in window coordinates. A zoomed page's CSS pixel is more than one window pixel, so the box is
   * scaled by the view's zoom factor - the same conversion Quick Look's origin uses.
   */
  private cardRect(tab: SelectionTab, css: SelectionRect): Rect | null {
    const area = this.host.pageArea(tab.id)
    if (area === null || tab.contents.isDestroyed()) return null
    const bounds = tab.bounds()
    const zoom = tab.contents.getZoomFactor()
    return placeSelectionCard(
      { x: bounds.x + css.x * zoom, y: bounds.y + css.y * zoom, width: css.width * zoom, height: css.height * zoom },
      area
    )
  }

  /**
   * Show the result card over this tab, in its loading state.
   *
   * False means there was nothing to place it over - the tab closed, another tab is in front, or the
   * page has no area yet. The caller keeps its state so an Apply button that arrives later still
   * answers with a refusal instead of a crash.
   */
  show(tabId: number, id: string, anchor: SelectionRect): boolean {
    const tab = this.host.tab(tabId)
    if (!tab || tab.id !== this.host.activeId() || this.host.contentBounds() === null) return false
    const rect = this.cardRect(tab, anchor)
    if (rect === null) return false
    this.close()
    let created: SelectionCardHandle
    created = this.createCard(
      {
        window: this.host.window,
        onClosed: () => {
          if (this.card === created) {
            this.card = null
            this.parentId = null
            this.anchor = null
          }
          if (!this.host.pageHidden()) this.host.focusActivePage()
        }
      },
      {
        id,
        tabId,
        rect,
        url: selectionCardUrl(id)
      }
    )
    this.card = created
    this.parentId = tabId
    this.anchor = anchor
    return true
  }

  /** Reload the card's document after the answer or an apply result changed what it says. */
  reload(id: string, url: string): void {
    if (this.card?.id !== id) return
    this.card.reload(url)
  }

  close(id?: string): void {
    const card = this.card
    if (card === null) return
    if (id !== undefined && card.id !== id) return
    this.card = null
    this.parentId = null
    this.anchor = null
    card.close()
  }

  /**
   * Put rewritten text into the page's focused field, and answer with the page's verdict.
   *
   * The page script owns the target: it saved the range when the bar was drawn and repeats the
   * password check at the moment of writing. Main focuses the page first because clicking the card
   * moved keyboard focus to a different view; without that, `execCommand` would target nothing.
   */
  write(tabId: number, mode: SelectionWriteMode, text: string): Promise<string> {
    const tab = this.host.tab(tabId)
    if (!tab || tab.contents.isDestroyed()) return Promise.resolve('no-target')
    const contents = tab.contents
    contents.focus()
    return contents
      .executeJavaScriptInIsolatedWorld(SELECTION_WORLD, [{ code: selectionBarWriteScript(mode, text) }])
      .then((answer: unknown) => (typeof answer === 'string' ? answer : 'exec-failed'))
      .catch(() => 'exec-failed')
  }

  hasCard(): boolean {
    return this.card !== null
  }

  parentTabId(): number | null {
    return this.parentId
  }

  setVisible(visible: boolean): void {
    this.card?.setVisible(visible)
  }

  relayout(): void {
    const parentId = this.parentId
    const card = this.card
    if (parentId === null || card === null || this.anchor === null) return
    const tab = this.host.tab(parentId)
    if (tab === null) {
      this.close()
      return
    }
    const rect = this.cardRect(tab, this.anchor)
    if (rect !== null) card.relayout(rect)
  }
}
