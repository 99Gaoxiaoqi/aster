import { WebContentsView, type BrowserWindow, type Session } from 'electron'

import type { BrowserManager } from '../browser-manager'
import { DEFAULT_PROFILE_ID } from '../../shared/profiles'

const PANEL_WIDTH = 380

interface PanelOptions {
  path?: string
  enabled?: boolean
}

/**
 * Minimal chrome.sidePanel host: one WebContentsView over the right edge of the main window,
 * backed by the profile's session. Options and behavior are kept per extension and tab; open
 * resolves the extension page path and shows it; close removes the view. No native browser chrome
 * or action-click wiring is claimed beyond the panel behavior flag.
 */
export class SidePanels {
  private readonly options = new Map<string, PanelOptions>()
  private readonly behavior = new Map<string, { openPanelOnActionClick: boolean }>()
  private view: WebContentsView | null = null
  private shownExtension = ''
  private shownUrl = ''
  private resizeListener: (() => void) | null = null

  constructor(
    private readonly deps: {
      session: Session
      window: () => BrowserWindow | null
      browser: () => BrowserManager | null
      profileId: string
    }
  ) {}

  private key(extensionId: string, tabId: number | undefined): string {
    return `${extensionId}:${tabId === undefined ? 'default' : String(tabId)}`
  }

  private tabBelongs(tabId: number): boolean {
    const tab = this.deps.browser()?.tabForWebContents(tabId)
    return tab !== undefined && tab !== null && (tab.profileId ?? DEFAULT_PROFILE_ID) === this.deps.profileId
  }

  private resolveTab(tabId: unknown): number {
    if (typeof tabId === 'number') {
      if (!this.tabBelongs(tabId)) throw new Error(`No tab with id: ${tabId} in this profile.`)
      return tabId
    }
    const browser = this.deps.browser()
    const active = browser?.activeTab() ?? null
    if (browser === null || browser === undefined || active === null || (active.profileId ?? DEFAULT_PROFILE_ID) !== this.deps.profileId) {
      throw new Error('No active tab for the side panel.')
    }
    const contents = browser.webContentsOf(active.id)
    if (contents === null || contents === undefined) throw new Error('No active tab for the side panel.')
    return contents.id
  }

  private layout(): void {
    const window = this.deps.window()
    const view = this.view
    if (window === null || window.isDestroyed() || view === null || view.webContents.isDestroyed()) return
    const bounds = window.getContentBounds()
    const width = Math.min(PANEL_WIDTH, Math.max(1, bounds.width))
    view.setBounds({ x: Math.max(0, bounds.width - width), y: 0, width, height: Math.max(1, bounds.height) })
  }

  private show(extensionId: string, url: string): void {
    const window = this.deps.window()
    if (window === null || window.isDestroyed()) throw new Error('The browser window is not available.')
    if (this.view !== null && this.shownExtension === extensionId && this.shownUrl === url) {
      this.layout()
      return
    }
    this.close()
    const view = new WebContentsView({
      webPreferences: {
        session: this.deps.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    this.view = view
    this.shownExtension = extensionId
    this.shownUrl = url
    window.contentView.addChildView(view)
    this.layout()
    this.resizeListener = () => this.layout()
    window.on('resize', this.resizeListener)
    void view.webContents.loadURL(url).catch((error) => {
      console.warn(`[extensions] ${extensionId}: side panel failed to load`, error)
    })
  }

  async call(extensionId: string, method: string, args: unknown[]): Promise<unknown> {
    const extension = this.deps.session.extensions.getExtension(extensionId)
    if (extension === null || extension === undefined) throw new Error('Not an installed extension')
    switch (method) {
      case 'sidePanel.setOptions': {
        const tabId = typeof args[1] === 'number' ? args[1] : undefined
        const options = (args[0] ?? {}) as PanelOptions
        if (tabId !== undefined && !this.tabBelongs(tabId)) throw new Error(`No tab with id: ${tabId} in this profile.`)
        const key = this.key(extensionId, tabId)
        const next: PanelOptions = {}
        if (typeof options.path === 'string') next.path = options.path
        if (typeof options.enabled === 'boolean') next.enabled = options.enabled
        this.options.set(key, next)
        if (next.enabled === false && this.shownExtension === extensionId) this.close()
        return undefined
      }
      case 'sidePanel.getOptions': {
        const tabId = typeof args[0] === 'number' ? args[0] : undefined
        if (tabId !== undefined && !this.tabBelongs(tabId)) throw new Error(`No tab with id: ${tabId} in this profile.`)
        const own = this.options.get(this.key(extensionId, tabId)) ?? {}
        const fallback = this.options.get(this.key(extensionId, undefined)) ?? {}
        const merged = { ...fallback, ...own }
        return {
          ...(merged.path === undefined ? {} : { path: merged.path }),
          enabled: merged.enabled !== false
        }
      }
      case 'sidePanel.setPanelBehavior': {
        const behavior = (args[0] ?? {}) as { openPanelOnActionClick?: boolean }
        this.behavior.set(extensionId, { openPanelOnActionClick: behavior.openPanelOnActionClick === true })
        return undefined
      }
      case 'sidePanel.getPanelBehavior': {
        return this.behavior.get(extensionId) ?? { openPanelOnActionClick: false }
      }
      case 'sidePanel.open': {
        const request = (args[0] ?? {}) as { tabId?: number; windowId?: number }
        const window = this.deps.window()
        if (request.windowId !== undefined && (window === null || window.id !== request.windowId)) {
          throw new Error(`No window with id: ${request.windowId}`)
        }
        const tabId = this.resolveTab(request.tabId)
        const own = this.options.get(this.key(extensionId, tabId)) ?? {}
        const fallback = this.options.get(this.key(extensionId, undefined)) ?? {}
        const merged = { ...fallback, ...own }
        if (merged.enabled === false) throw new Error('The side panel is disabled for this tab.')
        if (merged.path === undefined) throw new Error('No side panel path is set for this tab.')
        const url = new URL(merged.path, extension.url).toString()
        this.show(extensionId, url)
        return undefined
      }
      case 'sidePanel.close': {
        const request = (args[0] ?? {}) as { tabId?: number; windowId?: number }
        if (request.windowId !== undefined) {
          const window = this.deps.window()
          if (window === null || window.id !== request.windowId) throw new Error(`No window with id: ${request.windowId}`)
        }
        this.close()
        return undefined
      }
      default:
        throw new Error(`Unknown method ${method}`)
    }
  }

  close(): void {
    const window = this.deps.window()
    if (this.resizeListener !== null && window !== null && !window.isDestroyed()) {
      window.removeListener('resize', this.resizeListener)
    }
    this.resizeListener = null
    if (this.view !== null) {
      const view = this.view
      this.view = null
      try {
        if (!window?.isDestroyed()) window?.contentView.removeChildView(view)
      } catch {
        // Window already gone.
      }
      if (!view.webContents.isDestroyed()) view.webContents.close()
    }
    this.shownExtension = ''
    this.shownUrl = ''
  }

  dispose(): void {
    this.close()
    this.options.clear()
    this.behavior.clear()
  }
}
