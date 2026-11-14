import { BrowserWindow, WebContentsView, dialog } from 'electron'
import type { TabInfo, Rect, CreateTabOptions, ConfirmActionRequest } from '../shared/types'

interface TabRecord {
  id: number
  view: WebContentsView
  title: string
  url: string
  displayUrl: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  agent: boolean
  group: string
  color: string
  crashed: boolean
}

interface PersistedTab {
  url: string
  agent: boolean
  group: string
}

const USER_TAB_COLOR = '#7f95d1'
const AGENT_TAB_COLOR = '#4fd1a5'
const NEW_TAB_URL = 'aster://newtab'
const TOTAL_AGENT_TAB_LIMIT = 24

export class BrowserManager {
  private readonly tabs = new Map<number, TabRecord>()
  private nextTabId = 1
  private activeId: number | null = null
  private contentBounds: Rect | null = null
  private saveTimer: NodeJS.Timeout | undefined
  private restored = false

  constructor(
    private readonly win: BrowserWindow,
    private readonly emit: (event: { type: 'tabs'; tabs: TabInfo[]; activeId: number | null }) => void,
    private readonly agentTabLimit = 12,
    private readonly onVisit?: (visit: { title: string; url: string }) => void
  ) {}

  restore(urls: string[], activeIndex: number): void {
    if (this.restored) return
    this.restored = true
    if (urls.length === 0) {
      this.createTab({ active: true })
      return
    }
    urls.forEach((url, index) => {
      this.createTab({ url, active: index === Math.max(0, Math.min(activeIndex, urls.length - 1)) })
    })
  }

  createTab(options: CreateTabOptions = {}): TabInfo {
    const id = this.nextTabId++
    const url = options.url || NEW_TAB_URL
    const agent = options.agent === true
    const group = options.group ?? (agent ? 'Agent work' : 'Workspace')
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: true,
        autoplayPolicy: 'user-gesture-required'
      }
    })

    const record: TabRecord = {
      id,
      view,
      title: url === NEW_TAB_URL ? 'New tab' : url,
      url,
      displayUrl: url,
      loading: true,
      canGoBack: false,
      canGoForward: false,
      agent,
      group,
      color: agent ? AGENT_TAB_COLOR : USER_TAB_COLOR,
      crashed: false
    }
    this.tabs.set(id, record)
    this.bindTab(record)

    void view.webContents.loadURL(url).catch((error: unknown) => {
      if (!view.webContents.isDestroyed() && !String(error).includes('ERR_ABORTED')) {
        record.crashed = true
        record.loading = false
        this.publish()
      }
    })

    if (options.active !== false) this.activate(id)
    this.publish()
    this.scheduleSave()
    return this.info(record)
  }

  activate(id: number): TabInfo | null {
    const record = this.tabs.get(id)
    if (!record) return null
    for (const tab of this.tabs.values()) {
      if (tab.id !== id) this.win.contentView.removeChildView(tab.view)
    }
    this.win.contentView.addChildView(record.view)
    record.view.setBackgroundColor('#10131a')
    this.activeId = id
    if (this.contentBounds) this.applyBounds(record.view)
    record.view.webContents.focus()
    this.publish()
    this.scheduleSave()
    return this.info(record)
  }

  closeTab(id: number): void {
    const record = this.tabs.get(id)
    if (!record) return
    const remaining = [...this.tabs.values()].filter((tab) => tab.id !== id)
    this.tabs.delete(id)
    this.win.contentView.removeChildView(record.view)
    if (!record.view.webContents.isDestroyed()) record.view.webContents.close()

    if (this.activeId === id) {
      const next = remaining.findLast((tab) => !tab.agent) ?? remaining.at(-1)
      this.activeId = null
      if (next) this.activate(next.id)
      else this.createTab({ active: true })
    }
    this.publish()
    this.scheduleSave()
  }

  listTabs(): TabInfo[] {
    return [...this.tabs.values()].map((tab) => this.info(tab))
  }

  activeTab(): TabInfo | null {
    const active = this.activeId == null ? null : this.tabs.get(this.activeId)
    return active ? this.info(active) : null
  }

  getTab(id?: number) {
    const target = id == null ? this.activeId : id
    return target == null ? null : this.tabs.get(target) ?? null
  }

  accessibleToAgent(id: number): boolean {
    const record = this.tabs.get(id)
    if (!record) return false
    return record.agent || id === this.activeId
  }

  navigate(id: number | undefined, input: string): TabInfo | null {
    const record = this.getTab(id)
    if (!record) return null
    const url = normalizeUrl(input)
    record.loading = true
    record.crashed = false
    void record.view.webContents.loadURL(url).catch(() => undefined)
    this.publish()
    return this.info(record)
  }

  goBack(id?: number): void {
    const record = this.getTab(id)
    if (record?.view.webContents.navigationHistory.canGoBack()) {
      record.view.webContents.navigationHistory.goBack()
    }
  }

  goForward(id?: number): void {
    const record = this.getTab(id)
    if (record?.view.webContents.navigationHistory.canGoForward()) {
      record.view.webContents.navigationHistory.goForward()
    }
  }

  reload(id?: number): void {
    const record = this.getTab(id)
    if (record && !record.view.webContents.isDestroyed()) record.view.webContents.reload()
  }

  stop(id?: number): void {
    const record = this.getTab(id)
    if (record && !record.view.webContents.isDestroyed()) record.view.webContents.stop()
  }

  setContentBounds(bounds: Rect): void {
    this.contentBounds = bounds
    const active = this.activeId == null ? null : this.tabs.get(this.activeId)
    if (active) this.applyBounds(active.view)
  }

  async readTab(id?: number, maxChars = 24_000): Promise<{
    tabId: number
    title: string
    url: string
    text: string
    truncated: boolean
  }> {
    const record = this.getTab(id)
    if (!record || !this.accessibleToAgent(record.id)) {
      throw new Error('The agent may read only its active tab or its own agent tabs.')
    }
    const wc = record.view.webContents
    if (wc.isDestroyed()) throw new Error('The requested tab has closed.')
    const result = await wc.executeJavaScript(
      `(() => {
        const candidates = ['article', 'main', '[role="main"]'];
        let root = document.body;
        for (const selector of candidates) {
          const found = document.querySelector(selector);
          if (found && (found.innerText || '').trim().length > root.innerText.trim().length * 0.25) {
            root = found; break;
          }
        }
        return {
          title: document.title || '',
          url: location.href,
          text: (root?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim()
        };
      })()`,
      false
    ) as { title: string; url: string; text: string }
    const text = result.text.slice(0, maxChars)
    return {
      tabId: record.id,
      title: result.title || record.title,
      url: result.url || record.url,
      text,
      truncated: result.text.length > maxChars
    }
  }

  async screenshotTab(id?: number): Promise<{
    tabId: number
    title: string
    url: string
    dataUrl: string
  }> {
    const record = this.getTab(id)
    if (!record || !this.accessibleToAgent(record.id)) {
      throw new Error('The agent may capture only its active tab or its own agent tabs.')
    }
    const image = await record.view.webContents.capturePage()
    const dataUrl = image.toDataURL()
    return { tabId: record.id, title: record.title, url: record.url, dataUrl }
  }

  async openAgentTab(url: string, group = 'Agent work'): Promise<TabInfo> {
    const agentTabs = [...this.tabs.values()].filter((tab) => tab.agent)
    const groupTabs = agentTabs.filter((tab) => tab.group === group)
    if (groupTabs.length >= this.agentTabLimit) {
      throw new Error(
        `${this.agentTabLimit} tabs are already open for this task. Reuse one with navigate_tab, or close finished tabs before opening another.`
      )
    }
    if (agentTabs.length >= TOTAL_AGENT_TAB_LIMIT) {
      throw new Error(
        `${TOTAL_AGENT_TAB_LIMIT} agent tabs are already open across Aster. Close tabs you no longer need before opening more.`
      )
    }
    return this.createTab({ url, active: false, agent: true, group })
  }

  async navigateAgentTab(id: number, url: string): Promise<TabInfo> {
    const record = this.tabs.get(id)
    if (!record?.agent) throw new Error('navigate_tab can only move an Aster agent tab.')
    return this.navigate(id, url) ?? (() => { throw new Error('The requested agent tab has closed.') })()
  }

  async closeAgentTab(id: number): Promise<{ closed: boolean }> {
    const record = this.tabs.get(id)
    if (!record) return { closed: false }
    if (!record.agent) throw new Error('The agent may close only tabs that it opened.')
    this.closeTab(id)
    return { closed: true }
  }

  async confirmAction(request: ConfirmActionRequest): Promise<boolean> {
    const detail = request.detail ? request.detail.slice(0, 3_000) : undefined
    const result = await dialog.showMessageBox(this.win, {
      type: request.destructive ? 'warning' : 'question',
      buttons: ['Deny', 'Allow'],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
      title: 'Confirm action',
      message: request.summary,
      ...(detail ? { detail } : {}),
      normalizeAccessKeys: true
    })
    return result.response === 1
  }

  close(): void {
    this.saveNow()
    for (const tab of this.tabs.values()) {
      this.win.contentView.removeChildView(tab.view)
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
    }
    this.tabs.clear()
  }

  sessionState(): { tabs: PersistedTab[]; activeIndex: number } {
    const records = [...this.tabs.values()].filter((tab) => !tab.agent && tab.url !== NEW_TAB_URL)
    const activeIndex = Math.max(0, records.findIndex((tab) => tab.id === this.activeId))
    return {
      tabs: records.map((tab) => ({ url: tab.url, agent: false, group: tab.group })),
      activeIndex
    }
  }

  private bindTab(record: TabRecord): void {
    const wc = record.view.webContents

    const refresh = () => {
      if (wc.isDestroyed()) return
      record.title = wc.getTitle() || (record.url === NEW_TAB_URL ? 'New tab' : record.url)
      record.url = wc.getURL() || record.url
      record.displayUrl = record.url
      record.loading = wc.isLoading()
      const history = wc.navigationHistory
      record.canGoBack = history.canGoBack()
      record.canGoForward = history.canGoForward()
      this.publish()
      if (!record.loading) this.scheduleSave()
    }

    wc.on('page-title-updated', refresh)
    wc.on('did-start-loading', refresh)
    wc.on('did-stop-loading', refresh)
    wc.on('did-navigate', () => {
      refresh()
      const url = wc.getURL()
      if (!record.agent && /^https?:/i.test(url)) {
        this.onVisit?.({ title: wc.getTitle() || url, url })
      }
    })
    wc.on('did-navigate-in-page', refresh)
    wc.on('page-favicon-updated', () => {
      // Favicons will be added to persistence in the next milestone.
      refresh()
    })
    wc.on('render-process-gone', () => {
      record.crashed = true
      record.loading = false
      this.publish()
    })
    wc.setWindowOpenHandler(({ url }) => {
      this.createTab({ url, active: false })
      return { action: 'deny' }
    })
  }

  private applyBounds(view: WebContentsView): void {
    if (!this.contentBounds) return
    const { x, y, width, height } = this.contentBounds
    view.setBounds({
      x: Math.max(0, Math.round(x)),
      y: Math.max(0, Math.round(y)),
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height))
    })
  }

  private info(record: TabRecord): TabInfo {
    return {
      id: record.id,
      title: record.title,
      url: record.url,
      displayUrl: record.displayUrl,
      loading: record.loading,
      canGoBack: record.canGoBack,
      canGoForward: record.canGoForward,
      agent: record.agent,
      group: record.group,
      color: record.color,
      crashed: record.crashed
    }
  }

  private publish(): void {
    this.emit({ type: 'tabs', tabs: this.listTabs(), activeId: this.activeId })
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.saveNow(), 750)
  }

  private saveNow(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    try {
      sessionSaver?.(this.sessionState())
    } catch {
      // Persistence failures must not break browsing.
    }
  }
}

export let sessionSaver: ((state: { tabs: PersistedTab[]; activeIndex: number }) => void) | null = null
export function setSessionSaver(saver: typeof sessionSaver): void {
  sessionSaver = saver
}

export function normalizeUrl(input: string): string {
  const value = input.trim()
  if (!value) return NEW_TAB_URL
  if (/^(https?|aster|file|about):/i.test(value)) return value
  if (/^localhost(:\d+)?(\/|$)/i.test(value)) return `http://${value}`
  if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(:\d+)?(\/|$)/i.test(value)) return `https://${value}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(value)}`
}

export { NEW_TAB_URL }
