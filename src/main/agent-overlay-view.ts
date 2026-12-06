/**
 * The agent's one native layer over a page.
 *
 * A tab is a `WebContentsView` drawn above the window's DOM, so a dock drawn by the shell would be
 * painted underneath the page - the same fact Quick Look exists for. This is a second, transparent
 * view of its own, as wide as the pill it shows and no wider: unlike a full-page layer it can never
 * swallow a click meant for the page, which is the reason the whole visual layer is split between
 * this view (the one thing that needs a button) and stylesheets injected into the page (glow, cursor).
 *
 * It never takes the keyboard. A click that lands on it gives focus back to the page.
 */
import { WebContentsView } from 'electron'
import type { BrowserWindow } from 'electron'

import { AGENT_DOCK, dockRect, overlayVisible, type AgentDockState } from '../shared/agent-visuals'
import type { Rect } from '../shared/types'

export interface AgentOverlayLabels {
  working: string
  waiting: string
  driving: string
  stop: string
  takeOver: string
  handBack: string
}

export interface AgentOverlayHost {
  /** A button on the dock. `tabId` comes from the page, never from the caller's state. */
  action(action: 'stop' | 'takeover' | 'handback', tabId: number): void
  /** The page lost a click to the dock: the keyboard belongs to the page. */
  restoreFocus(): void
}

const ACTIONS: Readonly<Record<string, 'stop' | 'takeover' | 'handback'>> = {
  stop: 'stop',
  takeover: 'takeover',
  handback: 'handback'
}

/** The overlay document: one pill, and the globals main calls. No bridge, no network. */
const overlayHtml = (labels: AgentOverlayLabels): string => `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; }
  body { display: flex; align-items: center; justify-content: center; padding: ${AGENT_DOCK.margin}px;
    box-sizing: border-box; font: 12.5px/1 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei UI", sans-serif; }
  #pill { display: flex; align-items: center; gap: 10px; max-width: 100%; height: ${AGENT_DOCK.height}px;
    box-sizing: border-box; padding: 0 12px; border-radius: 999px; background: Canvas;
    color: CanvasText; box-shadow: 0 2px 14px color-mix(in srgb, CanvasText 28%, transparent);
    border: 1px solid color-mix(in srgb, CanvasText 14%, transparent); white-space: nowrap; }
  #dot { width: 7px; height: 7px; border-radius: 50%; background: #5b8cff; flex: none; }
  body[data-mode="waiting"] #dot { background: #d98a1f; }
  #text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  #step { color: color-mix(in srgb, CanvasText 62%, transparent); }
  a { flex: none; color: inherit; text-decoration: none; padding: 4px 8px; border-radius: 999px;
    font-weight: 600; background: color-mix(in srgb, CanvasText 8%, Canvas); }
  a:hover { background: color-mix(in srgb, CanvasText 16%, Canvas); }
  a:focus-visible { outline: 2px solid Highlight; outline-offset: 1px; }
  @media (prefers-reduced-motion: no-preference) { body { transition: opacity 120ms ease-out; } }
  body[data-on="0"] { opacity: 0; }
</style></head>
<body data-mode="working" data-on="0"><div id="pill">
  <span id="dot"></span><span id="text"></span><span id="step"></span>
  <span id="buttons"></span>
</div>
<script>
  const LABELS = ${JSON.stringify(labels)}
  const body = document.body
  const pill = document.getElementById('pill')
  const text = document.getElementById('text')
  const step = document.getElementById('step')
  const buttons = document.getElementById('buttons')
  window.setDock = (state) => {
    if (state === null) {
      body.dataset.on = '0'
      return ${AGENT_DOCK.margin * 2}
    }
    body.dataset.on = '1'
    body.dataset.mode = state.mode
    text.textContent = state.title || state.url || ''
    step.textContent = state.step && state.step.tool ? state.step.tool + (state.step.target ? ' · ' + state.step.target : '') : (state.mode === 'waiting' ? LABELS.waiting : state.mode === 'driving' ? LABELS.driving : LABELS.working)
    buttons.textContent = ''
    const add = (action, label) => {
      const link = document.createElement('a')
      link.href = 'aster://agent-overlay/' + action + '?tab=' + encodeURIComponent(state.tabId)
      link.textContent = label
      buttons.appendChild(link)
    }
    if (state.canStop) add('stop', LABELS.stop)
    if (state.canTakeOver) add('takeover', LABELS.takeOver)
    if (state.canHandBack) add('handback', LABELS.handBack)
    // The width the view must take: the pill plus the shadow room on both sides.
    return Math.ceil(pill.getBoundingClientRect().width) + 2 * ${AGENT_DOCK.margin} + 2
  }
</script></body></html>`

export class AgentOverlayView {
  private readonly view: WebContentsView
  private shown = false
  private area: Rect | null = null
  private state: AgentDockState | null = null
  private covered = false
  private pageHidden = false
  private ready: Promise<void>
  private render = 0
  private disposed = false

  constructor(
    private readonly win: BrowserWindow,
    private readonly host: AgentOverlayHost,
    labels: AgentOverlayLabels
  ) {
    this.view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
    })
    this.view.setBackgroundColor('#00000000') // colour-literal:ok #00000000 a transparent layer, not a surface
    this.view.setBorderRadius(0)
    this.view.setVisible(false)
    this.view.setBounds({ x: 0, y: 0, width: 1, height: 1 })
    this.win.contentView.addChildView(this.view)
    const wc = this.view.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (event, url) => {
      const action = actionOf(url)
      if (action === null) return
      event.preventDefault()
      const tabId = tabOf(url)
      if (tabId !== null) this.host.action(action, tabId)
    })
    wc.on('focus', () => this.host.restoreFocus())
    this.ready = wc
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(overlayHtml(labels))}`)
      .catch(() => undefined)
  }

  /** The page's box moved, or what should be shown changed. */
  update(area: Rect | null, state: AgentDockState | null, covered: boolean, pageHidden: boolean): void {
    this.area = area
    this.state = state
    this.covered = covered
    this.pageHidden = pageHidden
    this.place()
  }

  /** The window became full screen, or came back; a page was hidden behind a modal. */
  setPageHidden(hidden: boolean): void {
    this.pageHidden = hidden
    this.place()
  }

  /** Back above the page views after a tab was activated. */
  raise(): void {
    if (this.disposed || !this.shown) return
    this.win.contentView.addChildView(this.view)
  }

  destroy(): void {
    if (this.disposed) return
    this.disposed = true
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(this.view)
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close()
  }

  private place(): void {
    if (this.disposed || this.win.isDestroyed() || this.view.webContents.isDestroyed()) return
    const allowed = overlayVisible({
      windowVisible: this.win.isVisible(),
      minimized: this.win.isMinimized(),
      fullscreen: this.win.isFullScreen(),
      pageHidden: this.pageHidden,
      covered: this.covered,
      pageArea: this.area
    })
    if (!allowed || this.state === null || this.area === null) {
      this.hide()
      return
    }
    const generation = ++this.render
    void this.ready?.then(() => {
      if (generation !== this.render || this.disposed || this.view.webContents.isDestroyed()) return
      void this.view.webContents
        .executeJavaScript(`window.setDock(${JSON.stringify(this.state)})`, true)
        .then((measured: unknown) => {
          if (generation !== this.render || !Number.isFinite(measured)) return
          if (this.area === null) return
          const rect = dockRect(this.area, Number(measured))
          if (rect === null) {
            this.hide()
            return
          }
          this.view.setBounds(rect)
          this.view.setVisible(true)
          this.shown = true
          this.win.contentView.addChildView(this.view)
        })
        .catch(() => undefined)
    })
  }

  private hide(): void {
    if (!this.shown) return
    this.shown = false
    this.view.setVisible(false)
    this.view.setBounds({ x: 0, y: 0, width: 1, height: 1 })
  }
}

function actionOf(url: string): 'stop' | 'takeover' | 'handback' | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'aster:' || parsed.hostname !== 'agent-overlay') return null
  return ACTIONS[parsed.pathname.replace(/^\//, '')] ?? null
}

function tabOf(url: string): number | null {
  try {
    const value = Number(new URL(url).searchParams.get('tab'))
    return Number.isInteger(value) && value > 0 ? value : null
  } catch {
    return null
  }
}
