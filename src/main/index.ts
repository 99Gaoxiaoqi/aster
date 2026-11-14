import { app, BrowserWindow, ipcMain, protocol } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BrowserManager, setSessionSaver } from './browser-manager'
import { AgentHost } from './agent-host'
import { SettingsStore } from './settings-store'
import { HistoryStore } from './history-store'
import { SkillsStore } from './skills-store'
import type { CreateTabOptions, PromptRequest, ProviderConfig } from '../shared/types'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'aster',
    privileges: { standard: true, secure: true, supportFetchAPI: true }
  }
])

interface SessionFile {
  tabs: Array<{ url: string; agent?: boolean; group?: string }>
  activeIndex: number
}

let mainWindow: BrowserWindow | null = null
let browser: BrowserManager | null = null
let agent: AgentHost | null = null
let settings: SettingsStore | null = null
let history: HistoryStore | null = null
let skills: SkillsStore | null = null

const gotSingleInstance = app.requestSingleInstanceLock()
if (!gotSingleInstance) {
  app.quit()
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1060,
    minHeight: 640,
    show: false,
    frame: false,
    backgroundColor: '#080b12',
    title: 'Aster',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })

  win.once('ready-to-show', () => win.show())
  win.on('maximize', () => broadcast({ type: 'window', maximized: true }))
  win.on('unmaximize', () => broadcast({ type: 'window', maximized: false }))
  win.on('closed', () => {
    mainWindow = null
  })
  win.on('close', (event) => {
    if (!browser) return
    event.preventDefault()
    browser.close()
    agent?.close()
    win.destroy()
  })

  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))

  return win
}

function broadcast(event: unknown): void {
  mainWindow?.webContents.send('aster:event', event)
}

function readSession(): SessionFile {
  try {
    const file = sessionPath()
    if (!existsSync(file)) return { tabs: [], activeIndex: 0 }
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<SessionFile>
    return {
      tabs: Array.isArray(parsed.tabs) ? parsed.tabs : [],
      activeIndex: typeof parsed.activeIndex === 'number' ? parsed.activeIndex : 0
    }
  } catch {
    return { tabs: [], activeIndex: 0 }
  }
}

function writeSession(state: SessionFile): void {
  try {
    const file = sessionPath()
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    const contents = JSON.stringify({
      tabs: state.tabs,
      activeIndex: state.activeIndex
    } satisfies SessionFile)
    writeFileSync(temporary, contents, { mode: 0o600 })
    renameSync(temporary, file)
  } catch {
    // A failed session write should not prevent shutdown.
  }
}

function sessionPath(): string {
  return join(app.getPath('userData'), 'session.json')
}

function newTabPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>New tab</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    min-height: 100vh; margin: 0; display: grid; place-items: center;
    font-family: "Avenir Next", "Segoe UI Variable Display", "Segoe UI", Inter, sans-serif;
    color: #e9edf6; background:
      radial-gradient(52rem 30rem at 18% -8%, #243b62f2, transparent 60%),
      radial-gradient(48rem 28rem at 92% 100%, #124b3cc9, transparent 64%),
      linear-gradient(160deg, #070a11, #0c111a 55%, #080c14);
  }
  main { width: min(680px, calc(100vw - 64px)); text-align: center; }
  mark { font-size: 13px; font-weight: 700; letter-spacing: .24em; text-transform: uppercase; color: #63e6b8; }
  h1 { margin: 18px 0 30px; font-size: clamp(44px, 7vw, 78px); line-height: .92; letter-spacing: -.055em; }
  h1 span { display: block; color: #8b98b5; font-size: clamp(15px, 1.5vw, 20px); font-weight: 400; letter-spacing: -.01em; margin-top: 18px; }
  form { display: flex; align-items: center; gap: 10px; padding: 10px 10px 10px 22px; border: 1px solid #ffffff24; border-radius: 999px; background: #ffffff12; box-shadow: 0 20px 70px #00000052; backdrop-filter: blur(16px); }
  input { flex: 1; min-width: 0; height: 42px; border: 0; outline: 0; font: inherit; font-size: 16px; color: inherit; background: transparent; }
  input::placeholder { color: #919eb8; }
  button { height: 42px; padding: 0 24px; border: 0; border-radius: 999px; background: #58f0bd; color: #04211a; font-weight: 750; cursor: pointer; }
  footer { margin-top: 32px; color: #79839a; font-size: 12px; }
</style>
</head>
<body>
<main>
  <mark>Aster</mark>
  <h1>Ask, browse, act.<span>A local browser with a careful agent beside you.</span></h1>
  <form action="https://duckduckgo.com/" method="GET">
    <input name="q" autofocus autocomplete="off" placeholder="Search the web or enter an address">
    <button type="submit">Go</button>
  </form>
  <footer>Agent work opens in background tabs. You stay in front.</footer>
</main>
</body>
</html>`
}

async function bootstrap(): Promise<void> {
  settings = new SettingsStore()
  protocol.handle('aster', () => {
    return new Response(newTabPage(), {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    })
  })

  mainWindow = createWindow()
  if (!mainWindow) throw new Error('The Aster window could not be created.')
  history = new HistoryStore(join(app.getPath('userData'), 'history.jsonl'))
  skills = new SkillsStore(join(app.getPath('userData'), 'skills'))
  browser = new BrowserManager(
    mainWindow,
    broadcast,
    settings.get().agentTabLimit,
    (visit) => history?.append(visit)
  )
  agent = new AgentHost(browser, settings, broadcast)
  setSessionSaver((state) => writeSession(state))

  const session = settings.get().restoreSession ? readSession() : { tabs: [], activeIndex: 0 }
  browser.restore(
    session.tabs.map((tab) => tab.url),
    session.activeIndex
  )
  agent.start()

  registerIpc()
}

function registerIpc(): void {
  ipcMain.handle('aster:window:minimize', () => mainWindow?.minimize())
  ipcMain.handle('aster:window:maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize()
    else mainWindow?.maximize()
    return mainWindow?.isMaximized() ?? false
  })
  ipcMain.handle('aster:window:close', () => mainWindow?.close())
  ipcMain.handle('aster:window:isMaximized', () => mainWindow?.isMaximized() ?? false)

  ipcMain.handle('aster:tabs:list', () => browser?.listTabs() ?? [])
  ipcMain.handle('aster:tabs:create', (_event, options: CreateTabOptions) => browser?.createTab(options))
  ipcMain.handle('aster:tabs:activate', (_event, id: number) => browser?.activate(id))
  ipcMain.handle('aster:tabs:close', (_event, id: number) => browser?.closeTab(id))
  ipcMain.handle('aster:tabs:navigate', (_event, id: number | undefined, input: string) => browser?.navigate(id, input))
  ipcMain.handle('aster:tabs:back', (_event, id?: number) => browser?.goBack(id))
  ipcMain.handle('aster:tabs:forward', (_event, id?: number) => browser?.goForward(id))
  ipcMain.handle('aster:tabs:reload', (_event, id?: number) => browser?.reload(id))
  ipcMain.handle('aster:tabs:stop', (_event, id?: number) => browser?.stop(id))

  ipcMain.handle('aster:layout:setContentBounds', (_event, bounds) => browser?.setContentBounds(bounds))

  ipcMain.handle('aster:agent:prompt', (_event, request: PromptRequest) => agent?.prompt(request))
  ipcMain.handle('aster:agent:stop', () => agent?.stop())
  ipcMain.handle('aster:agent:state', () => agent?.state())
  ipcMain.handle('aster:settings:get', () => settings?.publicPath())
  ipcMain.handle('aster:settings:saveProvider', (_event, provider: ProviderConfig) => {
    settings?.setProvider(provider)
    void agent?.configure(provider).catch(() => undefined)
    return settings?.publicPath()
  })

  ipcMain.handle('aster:history:list', (_event, options: { query?: string; limit?: number } = {}) => {
    return history?.list(options) ?? []
  })
  ipcMain.handle('aster:skills:list', () => skills?.list() ?? [])
  ipcMain.handle('aster:skills:read', (_event, name: string) => skills?.read(name) ?? '')
  ipcMain.handle('aster:skills:save', (_event, input: { name: string; content: string }) =>
    skills?.save(input.name, input.content)
  )
}

app.whenReady().then(() => {
  void bootstrap()
})

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void bootstrap()
})
