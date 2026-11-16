import { app, BrowserWindow, ipcMain, protocol } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BrowserManager, setSessionSaver } from './browser-manager'
import { AgentHost } from './agent-host'
import { SettingsStore } from './settings-store'
import { HistoryStore } from './history-store'
import { SkillsStore } from './skills-store'
import { PermissionStore } from './permission-store'
import type { CreateTabOptions, PromptRequest, ProviderConfig, ConfirmAction } from '../shared/types'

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
let permissions: PermissionStore | null = null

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

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function historyPage(url: URL): string {
  const query = url.searchParams.get('q') ?? ''
  const action = url.searchParams.get('action')
  let notice = ''
  if (action === 'delete') {
    const id = url.searchParams.get('id') ?? ''
    notice = history?.delete(id) ? 'Removed that visit.' : 'That visit was not found.'
  } else if (action === 'clear' && url.searchParams.get('confirm') === 'yes') {
    history?.clear()
    notice = 'Cleared local history.'
  }

  const visits = history?.list({ query, limit: 500 }) ?? []
  const total = history?.count() ?? 0
  const showClearConfirm = action === 'clear'
  const groups = new Map<string, typeof visits>()
  const dayFormat = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })
  const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
  for (const visit of visits) {
    const key = dayFormat.format(new Date(visit.visitedAt))
    const group = groups.get(key) ?? []
    group.push(visit)
    groups.set(key, group)
  }

  const preservedQuery = query ? `&q=${encodeURIComponent(query)}` : ''
  const groupHtml = [...groups.entries()].map(([label, groupVisits]) => `
    <section>
      <h2>${escapeHtml(label)}</h2>
      <div class="items">
        ${groupVisits.map((visit) => `
          <article>
            <a class="visit" href="${escapeHtml(visit.url)}">
              <strong>${escapeHtml(visit.title || visit.url)}</strong>
              <span>${escapeHtml(visit.url)}</span>
            </a>
            <div class="visit-side">
              <time>${escapeHtml(timeFormat.format(new Date(visit.visitedAt)))}</time>
              <a class="remove" href="aster://history?action=delete&id=${encodeURIComponent(visit.id)}${preservedQuery}">Remove</a>
            </div>
          </article>
        `).join('')}
      </div>
    </section>
  `).join('')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>History</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    min-height: 100vh; margin: 0; color: #e8edf8;
    font-family: "Avenir Next", "Segoe UI Variable Text", "Segoe UI", Inter, sans-serif;
    background:
      radial-gradient(48rem 24rem at 84% -10%, #1c3d59f0, transparent 62%),
      radial-gradient(40rem 22rem at 0% 110%, #14453ac2, transparent 64%),
      linear-gradient(155deg, #080b12, #0d1119 52%, #090d14);
  }
  header, main { width: min(900px, calc(100% - 52px)); margin: auto; }
  header { padding: 34px 0 16px; }
  mark { color: #63e6b8; font-size: 11px; font-weight: 800; letter-spacing: .24em; text-transform: uppercase; }
  h1 { margin: 8px 0 20px; font-size: 38px; line-height: 1; letter-spacing: -.05em; }
  .row { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
  form.search { flex: 1; min-width: 220px; display: flex; height: 40px; overflow: hidden; border: 1px solid #ffffff22; border-radius: 999px; background: #ffffff10; }
  form.search input { flex: 1; min-width: 0; border: 0; padding: 0 15px; outline: 0; color: inherit; background: transparent; font: inherit; font-size: 13px; }
  form.search button { border: 0; padding: 0 17px; background: #5df0bd; color: #04251d; font-weight: 750; cursor: pointer; }
  .danger, .quiet { height: 40px; padding: 0 13px; display: inline-flex; align-items: center; border-radius: 999px; font-size: 12px; text-decoration: none; }
  .danger { border: 1px solid #ff6b7a52; color: #ffb5bd; background: #ff6b7a14; }
  .danger:hover { background: #ff6b7a24; }
  .quiet { border: 1px solid #ffffff22; color: #939db3; }
  .quiet:hover { color: #e8edf8; background: #ffffff10; }
  .notice { margin: 12px 0 0; color: #7fe6c0; font-size: 12px; }
  main { padding-bottom: 38px; }
  section { margin-top: 20px; }
  h2 { margin: 0 0 9px; font-size: 13px; color: #939db3; font-weight: 650; }
  .items { display: flex; flex-direction: column; gap: 7px; }
  article {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px;
    padding: 8px 9px 8px 12px; border: 1px solid #ffffff13; border-radius: 12px; background: #ffffff09;
  }
  .visit { min-width: 0; display: grid; gap: 2px; color: inherit; text-decoration: none; }
  .visit strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
  .visit span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #79839a; font-size: 11px; }
  .visit:hover strong { color: #8bf8cf; }
  .visit-side { display: flex; align-items: center; gap: 9px; }
  time { color: #79839a; font-size: 11px; }
  .remove { color: #939db3; font-size: 11px; text-decoration: none; padding: 5px 8px; border-radius: 7px; }
  .remove:hover { color: #ffb5bd; background: #ff6b7a18; }
  .empty { margin-top: 34px; padding: 28px; text-align: center; border: 1px dashed #ffffff25; border-radius: 18px; color: #79839a; }
  .count { color: #79839a; font-size: 11px; }
  @media (max-width: 620px) { article { grid-template-columns: 1fr; } .visit-side { justify-content: space-between; } }
</style>
</head>
<body>
<header>
  <mark>Aster library</mark>
  <h1>History</h1>
  <div class="row">
    <form action="aster://history" class="search" method="GET">
      <input autocomplete="off" name="q" placeholder="Search titles and addresses" value="${escapeHtml(query)}">
      <button type="submit">Search</button>
    </form>
    ${showClearConfirm
      ? `<a class="danger" href="aster://history?action=clear&confirm=yes${preservedQuery}">Really clear all</a>`
      : `<a class="danger" href="aster://history?action=clear${preservedQuery}">Clear</a>`}
    <a class="quiet" href="aster://newtab">New tab</a>
  </div>
  <p class="notice">${escapeHtml(notice)} ${total} visits stored locally. Showing ${visits.length}.</p>
</header>
<main>
  ${visits.length === 0
    ? '<div class="empty">No matching local visits yet.</div>'
    : groupHtml}
</main>
</body>
</html>`
}

async function bootstrap(): Promise<void> {
  settings = new SettingsStore()
  protocol.handle('aster', (request: Request) => {
    const url = new URL(request.url)
    if (url.hostname === 'history' || url.pathname === '/history') {
      return new Response(historyPage(url), {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store'
        }
      })
    }
    return new Response(newTabPage(), {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    })
  })

  mainWindow = createWindow()
  if (!mainWindow) throw new Error('The Aster window could not be created.')
  history = new HistoryStore(join(app.getPath('userData'), 'history.jsonl'))
  skills = new SkillsStore(join(app.getPath('userData'), 'skills'))
  permissions = new PermissionStore(join(app.getPath('userData'), 'permissions.json'))
  browser = new BrowserManager(
    mainWindow,
    broadcast,
    settings.get().agentTabLimit,
    (visit) => history?.append(visit),
    permissions,
    (card) => broadcast({ type: 'permission', card })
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
  ipcMain.handle('aster:tabs:takeOver', (_event, id: number) => browser?.takeOverTab(id) ?? null)
  ipcMain.handle('aster:tabs:handBack', (_event, id: number) => browser?.handBackTab(id) ?? null)
  // Same call as takeOver, so a failure here fails through the same throw path the UI already
  // renders. Registered only under ASTER_TEST_HOOKS=1: with the variable unset the channel
  // does not exist and invoke rejects, which is what makes the hook provably absent.
  if (process.env.ASTER_TEST_HOOKS === '1') {
    ipcMain.handle('aster:tabs:debugTakeOver', (_event, id: number) => browser?.takeOverTab(id) ?? null)
  }

  ipcMain.handle('aster:layout:setContentBounds', (_event, bounds) => browser?.setContentBounds(bounds))

  ipcMain.handle('aster:agent:prompt', (_event, request: PromptRequest) => agent?.prompt(request))
  ipcMain.handle('aster:agent:stop', () => agent?.stop())
  ipcMain.handle('aster:agent:state', () => agent?.state())
  ipcMain.handle('aster:agent:chats', () => agent?.chats() ?? [])
  ipcMain.handle('aster:agent:chatNew', () => agent?.chatNew())
  ipcMain.handle('aster:agent:chatOpen', (_event, id: string) => agent?.chatOpen(id))
  ipcMain.handle('aster:agent:chatRename', (_event, id: string, name: string) => agent?.chatRename(id, name))
  ipcMain.handle('aster:agent:chatDelete', (_event, id: string) => agent?.chatDelete(id))
  ipcMain.handle('aster:permission:respond', (_event, id: string, allowed: boolean, remember: boolean) =>
    browser?.respondPermission(id, allowed, remember) ?? false
  )
  ipcMain.handle('aster:permission:list', () => browser?.listPermissions() ?? [])
  ipcMain.handle('aster:permission:forget', (_event, origin: string, action: ConfirmAction) =>
    browser?.forgetPermission(origin, action)
  )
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
