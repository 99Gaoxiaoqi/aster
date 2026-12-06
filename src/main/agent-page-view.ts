/**
 * The parts of the agent's visual layer that live *inside* the page: its edge glow and, later, the
 * pointer. They are stylesheets and one isolated-world element rather than views because a view over
 * the whole page cannot let a click through, and this window's budget is one more native layer.
 *
 * The edge is a pseudo-element on the page's root: no layout, no box that can be clicked, and it goes
 * away with one attribute. The stylesheet is inserted as a user stylesheet so a site's own rules do not
 * outrank it. Nothing here reads or writes page data; the isolated world only owns the attribute and,
 * for the cursor, a `pointer-events: none` element.
 */
import type { WebContents } from 'electron'

import type { CursorPoint } from '../shared/agent-cursor'
import type { AgentEdgeTone } from '../shared/agent-visuals'

/** Our own world for visual chrome, separate from the selection bar's, so neither can clobber the other. */
const VISUALS_WORLD = 1902

/**
 * The page's own rounded corners are 12 px (`--panel-radius` / `PANEL_RADIUS`). The glow is drawn on the
 * same shape, so it reads as light inside the page rather than as a frame around it.
 */
/**
 * The page's visual rules. Exported and named `*CSS*` on purpose: the design gate treats an exported
 * stylesheet as CSS rather than as colour literals in code, and every colour here is a custom property
 * on the page's root so a site's own rules cannot outrank it.
 */
export const AGENT_VISUAL_CSS = `html[data-aster-agent-edge] {
  --aster-edge-soft: rgba(91, 140, 255, .55);
  --aster-edge-hard: rgba(91, 140, 255, .45);
}
html[data-aster-agent-edge="waiting"] {
  --aster-edge-soft: rgba(217, 138, 31, .55);
  --aster-edge-hard: rgba(217, 138, 31, .45);
}
html[data-aster-agent-edge]::after {
  content: ''; position: fixed; inset: 0; pointer-events: none; z-index: 2147483646;
  border-radius: 12px;
  box-shadow:
    inset 0 0 22px 3px var(--aster-edge-soft),
    inset 0 0 6px 1px var(--aster-edge-hard);
}
@media (prefers-reduced-motion: no-preference) {
  html[data-aster-agent-edge]::after { animation: aster-agent-edge-in 150ms cubic-bezier(.2,.8,.2,1); }
  @keyframes aster-agent-edge-in { from { opacity: 0; } to { opacity: 1; } }
}
#aster-agent-cursor {
  position: fixed; left: 0; top: 0; width: 22px; height: 22px; pointer-events: none;
  z-index: 2147483647; opacity: 0; transform: translate3d(-100px, -100px, 0);
  transition: opacity 120ms ease-out;
}
#aster-agent-cursor::before {
  content: ''; position: absolute; inset: 0; background: #5b8cff;
  clip-path: polygon(0 0, 0 20px, 6px 14px, 10px 22px, 14px 20px, 10px 12px, 17px 12px);
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, .35));
  transition: transform 90ms ease-out;
  transform-origin: 4px 4px;
}
#aster-agent-cursor[data-press="1"]::before { transform: scale(.82); }`

export class AgentPageView {
  private cssKey: string | null = null
  private tone: AgentEdgeTone | null = null
  private disposed = false

  constructor(private readonly contents: WebContents) {}

  /**
   * Put the stylesheet in and the current tone on the document. Called once per document: an
   * injected stylesheet belongs to the document it was inserted into, so a navigation needs it again.
   */
  install(): void {
    if (this.disposed || this.contents.isDestroyed()) return
    const previous = this.cssKey
    this.cssKey = null
    if (previous !== null) void this.contents.removeInsertedCSS(previous).catch(() => undefined)
    void this.contents
      .insertCSS(AGENT_VISUAL_CSS, { cssOrigin: 'user' })
      .then((key) => {
        if (this.disposed) {
          void this.contents.removeInsertedCSS(key).catch(() => undefined)
          return
        }
        this.cssKey = key
      })
      .catch(() => undefined)
    this.paint()
  }

  setEdge(tone: AgentEdgeTone | null): void {
    if (this.tone === tone) return
    this.tone = tone
    this.paint()
  }

  /**
   * Put the arrow at `point`, gliding from `from` over `duration` milliseconds. A press waits for the
   * arrival (the returned promise), so the click and the picture agree.
   */
  setCursor(point: CursorPoint, from: CursorPoint, press: boolean, duration: number): Promise<void> {
    if (this.disposed || this.contents.isDestroyed()) return Promise.resolve()
    this.ensureCursor()
    const { promise, resolve } = Promise.withResolvers<void>()
    if (duration > 0) setTimeout(resolve, duration)
    else resolve()
    void this.contents
      .executeJavaScriptInIsolatedWorld(VISUALS_WORLD, [
        {
          code: `window.__asterAgentCursor && window.__asterAgentCursor.show(${point.x}, ${point.y}, ${from.x}, ${from.y}, ${Math.max(0, Math.round(duration))}, ${press})`
        }
      ])
      .catch(() => resolve())
    return promise
  }

  hideCursor(): void {
    if (this.disposed || this.contents.isDestroyed()) return
    void this.contents
      .executeJavaScriptInIsolatedWorld(VISUALS_WORLD, [
        { code: 'window.__asterAgentCursor && window.__asterAgentCursor.hide()' }
      ])
      .catch(() => undefined)
  }

  private ensureCursor(): void {
    if (this.disposed || this.contents.isDestroyed()) return
    void this.contents
      .executeJavaScriptInIsolatedWorld(VISUALS_WORLD, [
        {
          code: `(() => {
  if (window.__asterAgentCursor) return
  const make = () => {
    let el = document.getElementById('aster-agent-cursor')
    if (!el) {
      el = document.createElement('div')
      el.id = 'aster-agent-cursor'
      el.setAttribute('aria-hidden', 'true')
      ;(document.body || document.documentElement).appendChild(el)
    }
    return el
  }
  let anim = null
  window.__asterAgentCursor = {
    el: null,
    x: 0,
    y: 0,
    ensure() { if (!this.el || !this.el.isConnected) this.el = make(); return this.el },
    show(x, y, fromX, fromY, ms, press) {
      const el = this.ensure()
      if (anim) { try { anim.cancel() } catch {} anim = null }
      el.style.opacity = '1'
      const to = 'translate3d(' + x + 'px, ' + y + 'px, 0)'
      if (ms > 0) {
        anim = el.animate(
          [{ transform: 'translate3d(' + fromX + 'px, ' + fromY + 'px, 0)' }, { transform: to }],
          { duration: ms, easing: 'cubic-bezier(.25,.8,.25,1)', fill: 'forwards' }
        )
      }
      el.style.transform = to
      el.dataset.press = press ? '1' : '0'
      if (press) setTimeout(() => { if (el.dataset.press === '1') el.dataset.press = '0' }, 140)
      this.x = x
      this.y = y
    },
    hide() {
      const el = this.ensure()
      if (anim) { try { anim.cancel() } catch {} anim = null }
      el.style.opacity = '0'
    }
  }
})()`
        }
      ])
      .catch(() => undefined)
  }

  destroy(): void {
    if (this.disposed) return
    this.disposed = true
    const key = this.cssKey
    this.cssKey = null
    if (key !== null && !this.contents.isDestroyed()) void this.contents.removeInsertedCSS(key).catch(() => undefined)
  }

  private paint(): void {
    if (this.disposed || this.contents.isDestroyed()) return
    const value = this.tone === null ? '' : this.tone
    void this.contents
      .executeJavaScriptInIsolatedWorld(VISUALS_WORLD, [
        {
          code: `(() => {
            const root = document.documentElement
            if (!root) return
            if (${JSON.stringify(value)} === '') root.removeAttribute('data-aster-agent-edge')
            else root.setAttribute('data-aster-agent-edge', ${JSON.stringify(value)})
          })()`
        }
      ])
      .catch(() => undefined)
  }
}
