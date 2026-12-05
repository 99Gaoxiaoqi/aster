/**
 * The Quick Look card's native layer.
 *
 * A second `WebContentsView` over the page, not a page inside the shell: the card has to show a real
 * site with its own cookies and its own scripts, and the shell's DOM is painted *under* a tab's view,
 * so nothing the renderer draws can appear over a page. That is the same fact the link-address pill and
 * the split panes are built around, and it is why this file exists next to `browser-manager.ts`.
 *
 * What it owns: the card's view, the page's dimming, and the animation between the link and the card.
 * What it does not: the card's lifetime. Opening and closing are decisions about a tab, so the manager
 * makes them and this class carries them out.
 *
 * The dimming is a stylesheet, not another view: `html::after` with a fixed, transparent, click-through
 * layer is painted by the page itself, cannot shift its layout, and goes away with one call. A view
 * with a translucent background would be a second native layer to keep in front of the page and behind
 * the card, and its transparency would depend on the platform's compositor.
 */
import { WebContentsView, systemPreferences } from 'electron'

import { MOTION_MS, motionDuration } from '../shared/motion'
import { QUICK_LOOK, quickLookClosePhase, quickLookKey, quickLookLayout, quickLookSettlePhase, type QuickLookLayout, type QuickLookPhase } from '../shared/quick-look'
import type { Rect } from '../shared/types'

/*
 * The card arrives on the slow tier and leaves on the base tier: an entrance has to say where it
 * came from, a dismissal should cost nothing. The numbers come from `shared/motion.ts`, the same
 * ones the stylesheet's `--motion-slow` / `--motion-base` hold, so the card and the dialogs it is
 * shaped like move on one clock rather than two.
 */

/** The page behind a card is dimmed by this much. A scrim, not a surface: it is always over a page. */
const DIM_SCRIM = 'rgba(0, 0, 0, 0.28)' // colour-literal:ok rgba( a scrim over the page behind a card, not a surface

/**
 * Fade the scrim in with the card; a page that goes dark in one frame reads as a flash.
 *
 * The keyframes ride along with the injected stylesheet because this is a page the app does not own:
 * it has no motion tokens to reach for, so the numbers arrive from `MOTION_MS`. The reduced-motion
 * query is inside the page's own CSS because the system setting applies to the page, not to us.
 */
const dimCss = (name: string, duration: number, easing: string, frame: string, fill = ''): string => `html::after {
  content: '';
  position: fixed;
  inset: 0;
  background: ${DIM_SCRIM};
  pointer-events: none;
  z-index: 2147483647;
  animation: ${name} ${duration}ms ${easing}${fill === '' ? '' : ` ${fill}`};
}
@keyframes ${name} { ${frame} }
@media (prefers-reduced-motion: reduce) {
  html::after { animation: none; }
}`
const DIM_IN_CSS = dimCss('quick-look-dim-in', MOTION_MS.slow, 'cubic-bezier(0.2, 0.8, 0.2, 1)', 'from { opacity: 0; }')
const DIM_OUT_CSS = dimCss(
  'quick-look-dim-out',
  MOTION_MS.base,
  'cubic-bezier(0.4, 0, 1, 1)',
  'to { opacity: 0; }',
  'forwards'
)

/** The system's own setting: the app does not get a second opinion about whether motion is wanted. */
const reducedMotion = (): boolean => systemPreferences.getAnimationSettings().prefersReducedMotion

export interface QuickLookOptions {
  readonly url: string
  /** The link's box in window coordinates, or null when the card was opened from a menu. */
  readonly origin: Rect | null
  /** The page's place: the card is laid out inside it, and follows it on resize. */
  readonly area: Rect
  /** The page the card belongs to. Its dimming is this view's job; its focus comes back on close. */
  readonly parent: Electron.WebContents
  /** The profile session the page behind is browsing in: the card is the same site, same login. */
  readonly session: Electron.Session
  /** Where the two controls are served from. */
  readonly controlsUrl: string
}

export interface QuickLookHost {
  readonly window: Electron.BrowserWindow
  /** The page is gone: forget the card and give the keyboard back to the page. */
  onClosed(): void
  /** "Open as a tab": the card's address becomes a real tab. */
  openAsTab(url: string): void
}

export class QuickLookView {
  readonly view: WebContentsView
  private readonly controls: WebContentsView
  /** The page's place, and the link the card grows from. Both change on a resize or a split. */
  private area: Rect
  private readonly link: Rect | null
  private layout: QuickLookLayout
  private dimKey: string | null = null
  /** The close fade's stylesheet, if one is in flight when the view goes. */
  private dimOutKey: string | null = null
  /** The page the card belongs to, remembered so the close fade can reach it after `wire` returns. */
  private parent: Electron.WebContents | null = null
  private readonly timers = new Set<NodeJS.Timeout>()
  private phase: QuickLookPhase = 'opening'
  /** Which animation owns the bounds; a newer one cancels the older so two steps cannot interleave. */
  private animation = 0
  private controlsShown = false

  constructor(private readonly host: QuickLookHost, options: QuickLookOptions) {
    this.area = options.area
    this.link = options.origin
    this.layout = quickLookLayout(this.area, this.link)
    this.view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        session: options.session
      }
    })
    this.view.setBackgroundColor('#ffffff') // colour-literal:ok #ffffff a page that has not painted yet, as a tab does
    this.view.setBorderRadius(QUICK_LOOK.radius)
    this.view.setVisible(true)
    this.view.setBounds(this.layout.origin)
    this.host.window.contentView.addChildView(this.view)

    this.controls = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
    })
    this.controls.setBackgroundColor('#00000000') // colour-literal:ok #00000000 transparent, as the link pill's view is
    this.controls.setBorderRadius(QUICK_LOOK.radius)
    this.controls.setVisible(false)
    this.host.window.contentView.addChildView(this.controls)
    void this.controls.webContents.loadURL(options.controlsUrl).catch(() => undefined)

    this.controls.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    this.wire(options.parent)
    this.animate(this.layout.origin, this.layout.card, motionDuration('slow', reducedMotion()), () => this.settle())
    void this.view.webContents.loadURL(options.url).catch(() => undefined)
  }

  /** The address the card currently shows, which is not the one it was opened with after a link. */
  get url(): string {
    const wc = this.view.webContents
    return wc.isDestroyed() ? '' : wc.getURL()
  }

  get isOpen(): boolean {
    return this.phase === 'open' || this.phase === 'opening'
  }

  /** The page's place moved or resized: the card and its controls follow. */
  relayout(area: Rect): void {
    this.area = area
    this.layout = quickLookLayout(area, this.link)
    if (this.phase === 'open' || this.phase === 'closing') {
      if (this.phase === 'open') this.view.setBounds(this.layout.card)
      this.moveControls(this.layout.controls)
    }
  }

  /** The window is hidden behind a modal: the card goes with the page. */
  setVisible(visible: boolean): void {
    if (this.phase === 'gone') return
    this.view.setVisible(visible)
    this.controls.setVisible(visible && this.controlsShown)
  }

  /** Esc, the Close control, or another tab: the card goes back into the link it came from. */
  close(): void {
    const next = quickLookClosePhase(this.phase)
    if (next === this.phase) return
    this.phase = next
    this.controls.setVisible(false)
    this.controlsShown = false
    // Read the card's bounds *now*: closing during the opening continues from the size it has
    // reached, which is what makes an interrupted open look like a reversal rather than a jump.
    const from = this.view.getBounds()
    const reduced = reducedMotion()
    // The page behind brightens as the card shrinks. Skipped under reduced motion, where the card
    // itself is already at its destination and a fade would be the only thing still moving.
    if (!reduced) this.fadeDimOut()
    this.animate(from, this.layout.origin, motionDuration('base', reduced), () => this.destroy())
  }

  /** "Open as a tab": the card's current address becomes a tab, and the card goes without an animation. */
  promote(): void {
    if (this.phase === 'gone') return
    const url = this.url
    this.destroy()
    if (url !== '') this.host.openAsTab(url)
  }

  /** Gone now, without the closing animation: another tab came in front, or the window is hiding pages. */
  discard(): void {
    this.destroy()
  }

  private wire(parent: Electron.WebContents): void {
    this.parent = parent
    const wc = this.view.webContents
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      // The decision is in `quick-look.ts`, where a test can reach it: a CDP key event never passes
      // through `before-input-event`, so the one place this behaviour can be checked is its own rule.
      const action = quickLookKey({ key: input.key, control: input.control, meta: input.meta })
      if (action === null) return
      event.preventDefault()
      if (action === 'promote') this.promote()
      else this.close()
    })
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) this.host.openAsTab(url)
      return { action: 'deny' }
    })
    wc.once('destroyed', () => this.destroy())
    void parent.insertCSS(DIM_IN_CSS).then((key) => {
      if (this.phase === 'gone') {
        void parent.removeInsertedCSS(key).catch(() => undefined)
        return
      }
      this.dimKey = key
    })
  }

  /** Put the closing fade on the page, keeping its handle so the stylesheet does not outlive the card. */
  private fadeDimOut(): void {
    const parent = this.parent
    if (parent === null || parent.isDestroyed()) return
    void parent
      .insertCSS(DIM_OUT_CSS)
      .then((key) => {
        if (this.phase === 'gone') {
          void parent.removeInsertedCSS(key).catch(() => undefined)
          return
        }
        this.dimOutKey = key
      })
      .catch(() => undefined)
  }

  /** The card has finished growing: its two controls appear and the keyboard goes to the page. */
  private settle(): void {
    // A close that arrived while the opening was stepping has already moved the phase; the stale
    // completion must not reopen the card or put its controls back on screen.
    if (quickLookSettlePhase(this.phase) !== 'open') return
    this.phase = 'open'
    this.view.setBounds(this.layout.card)
    this.placeControls()
    this.controls.setVisible(true)
    this.controlsShown = true
    const wc = this.view.webContents
    if (!wc.isDestroyed()) wc.focus()
  }

  private placeControls(): void {
    if (this.phase === 'gone') return
    this.moveControls(this.layout.controls)
  }

  private moveControls(rect: Rect): void {
    if (this.controls.webContents.isDestroyed()) return
    this.controls.setBounds(rect)
  }

  /**
   * Step the card's bounds from one rectangle to another.
   *
   * A view has no style engine to animate with, and a snapshot stage (the shape a full browser uses)
   * would mean a third webContents to hold one picture. Bounds are what the card *is*, so moving them
   * is both the honest animation and the cheap one: no pixels are copied, and the page being shown is
   * already inside the view.
   */
  private animate(from: Rect, to: Rect, duration: number, done: () => void): void {
    if (this.phase === 'gone' || this.view.webContents.isDestroyed()) return
    // One animation owns the bounds. Without this, a close during the opening would leave the
    // opening interval running: both would write `setBounds` every 16ms, the card would jitter
    // between the two destinations, and the opening's completion would call `settle` late.
    this.stopTimers()
    const generation = ++this.animation
    if (duration <= 0) {
      this.view.setBounds(to)
      done()
      return
    }
    const started = Date.now()
    const step = (): void => {
      if (generation !== this.animation) return
      if (this.phase === 'gone' || this.view.webContents.isDestroyed()) return
      const progress = Math.min(1, (Date.now() - started) / duration)
      // Ease out: quick at first, settling at the end - the card arrives, it does not coast.
      const eased = 1 - Math.pow(1 - progress, 3)
      this.view.setBounds({
        x: Math.round(from.x + (to.x - from.x) * eased),
        y: Math.round(from.y + (to.y - from.y) * eased),
        width: Math.max(1, Math.round(from.width + (to.width - from.width) * eased)),
        height: Math.max(1, Math.round(from.height + (to.height - from.height) * eased))
      })
      if (progress >= 1) {
        if (generation === this.animation) this.stopTimers()
        done()
      }
    }
    const timer = setInterval(step, 16)
    this.timers.add(timer)
  }

  private stopTimers(): void {
    for (const timer of this.timers) clearInterval(timer)
    this.timers.clear()
  }

  /** One way out: detach both views, drop the dimming, and tell the manager the card is gone. */
  private destroy(): void {
    if (this.phase === 'gone') return
    this.phase = 'gone'
    this.stopTimers()
    const window = this.host.window
    if (!window.isDestroyed()) {
      window.contentView.removeChildView(this.view)
      window.contentView.removeChildView(this.controls)
    }
    const parent = this.view.webContents
    if (!parent.isDestroyed()) {
      if (this.dimKey !== null) void parent.removeInsertedCSS(this.dimKey).catch(() => undefined)
      if (this.dimOutKey !== null) void parent.removeInsertedCSS(this.dimOutKey).catch(() => undefined)
    }
    this.dimKey = null
    this.dimOutKey = null
    this.parent = null
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close()
    if (!this.controls.webContents.isDestroyed()) this.controls.webContents.close()
    this.host.onClosed()
  }
}
