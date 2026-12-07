#!/usr/bin/env node
/**
 * Screenshots of the three surfaces this round reworked, in both themes.
 *
 * Why a static fixture instead of `npm run dev`: the task runs under a memory budget that
 * forbids a second Electron instance, and an Electron window cannot be trusted to be the
 * thing under test anyway (window size, DPI and the native page view all change the
 * composition). The stylesheet is the only thing every surface shares, so the fixture
 * loads `src/renderer/src/styles.css` verbatim and mounts the real class names from
 * `chrome.tsx`, `agent-panel.tsx` and `settings.tsx`. What it cannot prove is that those
 * components emit this DOM - the class lists below are copied, so a rename in the
 * component shows up here as an unstyled block rather than a silent pass.
 *
 *   node scripts/visual-shots.mjs                 # six PNGs under docs/visual-review/
 *   node scripts/visual-shots.mjs --out <dir>
 *   CHROME_PATH=... node scripts/visual-shots.mjs
 *
 * The capture is CDP's `Page.captureScreenshot` at 2x, so a hairline is one device pixel
 * and a 12px label is legible in review.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STYLES = readFileSync(path.join(ROOT, 'src', 'renderer', 'src', 'styles.css'), 'utf8').replace(/^\uFEFF/, '')
const outIndex = process.argv.indexOf('--out')
const OUT = outIndex >= 0 ? path.resolve(process.argv[outIndex + 1] ?? '') : path.join(ROOT, 'docs', 'visual-review')
const THEMES = ['light', 'dark']

const chromePath = () => {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter((candidate) => typeof candidate === 'string' && candidate !== '')
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  throw new Error('no Chrome found; set CHROME_PATH')
}

/**
 * The fixture's body. `styles.css` is real content and contains backticks / `${`, so it is
 * escaped before it is interpolated into a template literal - the same reason motion-probe
 * does it.
 */
const page = (surface, theme) => `<!doctype html>
<html lang="zh-CN" data-theme="${theme}" data-theme-color="sky">
<head><meta charset="utf-8"><style>${STYLES.replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}</style>
<style>
  html, body { height: 100%; }
  body { margin: 0; background: var(--backboard-side); }
  .shot { height: 100%; box-sizing: border-box; }
  .shot-sidebar { display: grid; justify-content: center; padding: 24px; }
  .shot-agent { display: grid; justify-content: center; padding: 24px; }
  .shot-settings { display: grid; place-items: center; }
  .shot .sidebar, .shot .agent-panel { height: 100%; }
</style></head>
<body>${surfaceBody(surface)}</body></html>`

const tabs = (entries) =>
  entries
    .map(
      ([title, state]) => `<button class="tab${state?.active ? ' active' : ''}${state?.selected ? ' selected' : ''}" type="button">
        <span class="tab-icon"><span class="tab-dot" style="background: var(--group-${state?.color ?? 'sky'})"></span></span>
        <span class="tab-title">${title}${state?.presence ? ` <span class="tab-presence ${state.presence}">${state.presence === 'running' ? '工作中' : '等待输入'}</span>` : ''}</span>
        <span class="tab-close">×</span>
      </button>`,
    )
    .join('')

const tiles = (letters) =>
  letters
    .map(
      ([letter, state]) => `<button class="pinned-tile${state === 'active' ? ' active' : ''}${state === 'selected' ? ' selected' : ''}" type="button">
        <span class="pinned-icon"><span class="pinned-initial">${letter}</span></span>
        <span class="pinned-dot" style="background: var(--group-${state === 'active' ? 'leaf' : 'iris'})"></span>
      </button>`,
    )
    .join('')

const surfaceBody = (surface) => {
  if (surface === 'agent') {
    return `<div class="shot shot-agent"><aside class="agent-panel">
      <header class="agent-head">
        <span class="status-dot running"></span>
        <div class="agent-title">
          <strong>Agent</strong>
          <span>正在工作</span>
        </div>
        <button class="icon-button" type="button" aria-label="会话">≡</button>
        <button class="icon-button" type="button" aria-label="设置">⚙</button>
      </header>
      <div class="chat">
        <article class="message user"><div class="message-body">把这个页面的标题改短一点，正文的段落间距也一起调一下。</div></article>
        <article class="message assistant"><div class="message-body"><div class="markdown">
          <p>标题已从 48 个字符缩到 22 个，并保留原有的关键词。段落间距从 8px 提到 12px，和侧栏的行距对齐。</p>
          <p>另外把两处彩色边框换成了留白加阴影：卡片之间的层次由 <code>--shadow-soft</code> 承担，不再靠强调色描边。</p>
          <pre><code>.markdown p { margin: 12px 0; }</code></pre>
        </div></div></article>
        <div class="tool">
          <details class="tool-details" open>
            <summary class="tool-head"><span class="tool-caret"></span><span class="tool-name">read</span><span class="tool-status">完成 · 0.3s</span></summary>
            <div class="tool-body">src/renderer/src/styles.css: 2680 行</div>
          </details>
        </div>
        <article class="message assistant"><div class="message-body"><div class="markdown"><p>还需要我把它用在标签页上吗？</p></div></div></article>
      </div>
      <div class="composer-wrap"><div class="composer">
        <div class="composer-context">
          <span class="context-chip"><span class="context-dot"></span><span class="context-title">Example Domain</span><button class="chip-remove" type="button">×</button></span>
        </div>
        <textarea placeholder="问点什么，或者让我去改……"></textarea>
        <div class="composer-tools">
          <button class="tool-button tool-icon" type="button" aria-label="图片"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="5" width="16" height="14" rx="3"/><path d="m5 16 4-4 3 3 3-4 4 5"/></svg></button>
          <button class="tool-button tool-icon" type="button" aria-label="引用当前标签"><span class="tool-at">@</span></button>
          <span class="skill-pill">
            <select class="skill-select"><option>不使用技能</option></select>
            <svg class="skill-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 9 6 6 6-6"/></svg>
          </span>
          <div class="recorder"><span class="recorder-status">没有在录制</span><button class="tool-button" type="button">开始录制</button></div>
        </div>
        <div class="composer-actions"><span class="hint">Enter 发送 · Shift+Enter 换行</span>
          <div class="composer-submit">
            <span class="composer-model"><button class="model-pill" type="button"><span class="model-name">deepseek-v4.1-flash</span><span class="model-effort">高</span></button></span>
            <button class="send" type="button" aria-label="发送"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 19V6m0 0-6 6m6-6 6 6"/></svg></button>
          </div>
        </div>
      </div></div>
    </aside></div>`
  }
  if (surface === 'sidebar') {
    return `<div class="shot shot-sidebar"><aside class="sidebar">
      <div class="sidebar-toolbar">
        <button class="icon-button" type="button" aria-label="历史记录">◷</button>
        <button class="icon-button" type="button" aria-label="设置">⚙</button>
        <button class="icon-button" type="button" aria-label="添加">+</button>
      </div>
      <div class="sidebar-scroll motion-live">
        <div class="sidebar-pins">
          <span class="sidebar-pin"><button class="sidebar-pin-open" type="button">Linear · 本周</button><button class="sidebar-pin-remove" type="button">×</button></span>
          <button class="sidebar-pin-add" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 4h6l-1 6 4 4H6l4-4z"/><path d="M12 14v6"/></svg>固定</button>
        </div>
        <div class="pinned-strip">${tiles([['G', 'active'], ['N'], ['Y'], ['M'], ['D']])}</div>
        <div class="group-label">未分组</div>
        <div class="tab-list">${tabs([
          ['GitHub · aster', { active: true, color: 'sky' }],
          ['设计系统', { color: 'iris', presence: 'running' }],
          ['Figma · 间距规范', { selected: true, color: 'rose' }],
          ['设计稿 v12', { color: 'mint' }],
          ['本地文档', { color: 'slate', presence: 'awaiting-input' }],
        ])}</div>
        <div class="group-section">
          <div class="group-head">
            <button class="group-toggle" type="button" aria-expanded="true">
              <span class="group-dot" style="background: var(--group-leaf)"></span>
              <span class="group-name">工作</span>
              <span class="group-count">4</span>
              <span class="group-chevron">▾</span>
            </button>
          </div>
          <div class="tab-list">${tabs([
            ['Linear · 本周', { color: 'amber' }],
            ['Notion · 规范', { color: 'slate' }],
            ['Slack · #design', { color: 'iris' }],
            ['日历', { color: 'mint' }],
          ])}</div>
        </div>
        <button class="new-tab" type="button">＋ 新建标签页</button>
      </div>
      <footer class="sidebar-foot">
        <div class="foot-bar">
          <button class="foot-icon" type="button" aria-label="技能建议">✦<span class="foot-badge">3</span></button>
          <button class="foot-icon" type="button" aria-label="历史记录">◷</button>
          <button class="foot-model" type="button">deepseek-v4.1-flash</button>
          <button class="foot-icon" type="button" aria-label="设置">⚙</button>
        </div>
      </footer>
    </aside></div>`
  }
  if (surface === 'newtab') {
    return `<div class="shot shot-newtab"><div class="newtab">
      <div class="newtab-inner">
        <section class="newtab-block">
          <h2 class="newtab-heading">最近</h2>
          <ul class="newtab-list">
            <li><a class="newtab-row" href="#"><span class="newtab-title">设计规范 · Aster</span></a></li>
            <li><a class="newtab-row" href="#"><span class="newtab-title">Electron 文档 · WebContentsView</span></a></li>
            <li><a class="newtab-row" href="#"><span class="newtab-title">Apple Human Interface Guidelines</span></a></li>
          </ul>
        </section>
        <section class="newtab-block">
          <h2 class="newtab-heading">书签</h2>
          <ul class="newtab-list">
            <li><a class="newtab-row" href="#"><span class="newtab-title">Linear · 本周</span></a></li>
            <li><a class="newtab-row" href="#"><span class="newtab-title">GitHub · aster</span></a></li>
          </ul>
        </section>
      </div>
    </div></div>`
  }
  return `<div class="shot shot-settings"><div class="overlay">
    <div class="dialog settings-dialog">
      <header class="settings-head"><h2>设置</h2><button class="ghost" type="button">关闭</button></header>
      <div class="settings-body">
        <nav class="settings-nav">
          <input class="settings-search" placeholder="搜索设置" />
          <div class="settings-nav-list">
            <button class="settings-nav-item" aria-current="page" type="button">◐ 外观</button>
            <button class="settings-nav-item" type="button">▤ 通用</button>
            <button class="settings-nav-item" type="button">⌨ 快捷键</button>
            <button class="settings-nav-item" type="button">◈ 站点权限</button>
            <button class="settings-nav-item" type="button">⊘ 广告拦截</button>
            <button class="settings-nav-item" type="button">▣ 扩展</button>
            <button class="settings-nav-item" type="button">◍ 个人资料</button>
            <button class="settings-nav-item" type="button">◇ 远程访问</button>
          </div>
          <select class="settings-nav-select"><option>外观</option></select>
        </nav>
        <div class="settings-panes"><section class="settings-pane">
          <div class="settings-card">
            <h3>外观</h3>
            <label class="field"><span>主题</span><select><option>跟随系统</option><option>浅色</option><option>深色</option></select></label>
            <label class="field"><span>主题色</span><select><option>天空蓝</option><option>薰衣草</option><option>薄荷</option></select></label>
            <label class="field"><span>字体大小</span><select><option>100%</option><option>110%</option><option>120%</option></select></label>
          </div>
          <div class="settings-card">
            <h3>行为</h3>
            <label class="field"><span>启动时</span><select><option>打开新标签页</option><option>恢复上次会话</option></select></label>
            <label class="field"><span>下载前询问保存位置</span><span class="switch on"><span class="switch-knob"></span></span></label>
            <label class="field"><span>关闭窗口时退出</span><span class="switch"><span class="switch-knob"></span></span></label>
          </div>
        </section></div>
      </div>
    </div>
  </div></div>`
}

/** A compact CDP client: one socket, sequential ids, a promise per reply. */
class Cdp {
  constructor(socket, timeoutMs = 20_000) {
    this.socket = socket
    this.timeoutMs = timeoutMs
    this.next = 1
    this.pending = new Map()
    this.closed = null
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.id === undefined) return
      const waiter = this.pending.get(message.id)
      if (waiter === undefined) return
      this.pending.delete(message.id)
      clearTimeout(waiter.timer)
      if (message.error) waiter.reject(new Error(message.error.message))
      else waiter.resolve(message.result)
    })
    const fail = (error) => {
      if (this.closed !== null) return
      this.closed = error
      for (const waiter of this.pending.values()) {
        clearTimeout(waiter.timer)
        waiter.reject(error)
      }
      this.pending.clear()
    }
    socket.addEventListener('close', () => fail(new Error('DevTools websocket closed')))
    socket.addEventListener('error', () => fail(new Error('DevTools websocket errored')))
  }
  send(method, params = {}) {
    if (this.closed !== null) return Promise.reject(this.closed)
    const id = this.next++
    this.socket.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} did not answer within ${this.timeoutMs}ms`))
      }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
    })
  }
  close() {
    this.socket.close()
  }
}

const waitForPort = async (file, deadline) => {
  for (;;) {
    if (existsSync(file)) {
      try {
        const [port] = readFileSync(file, 'utf8').trim().split('\n')
        if (port) return Number(port)
      } catch {
        // Windows can briefly hold the file while Chrome finishes writing it; retry until the deadline.
      }
    }
    if (Date.now() > deadline) throw new Error('Chrome never wrote DevToolsActivePort')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const main = async () => {
  mkdirSync(OUT, { recursive: true })
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aster-visual-'))
  const child = spawn(
    chromePath(),
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--window-size=1280,900',
      '--remote-debugging-port=0',
      `--user-data-dir=${path.join(dir, 'profile')}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  const written = []
  try {
    const port = await waitForPort(path.join(dir, 'profile', 'DevToolsActivePort'), Date.now() + 20_000)
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const target = targets.find((entry) => entry.type === 'page')
    if (target === undefined) throw new Error('no page target')
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', reject, { once: true })
    })
    const cdp = new Cdp(socket)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 2, mobile: false })

    const surfaces = ['agent', 'sidebar', 'settings', 'newtab']
    for (const surface of surfaces) {
      for (const theme of THEMES) {
        const file = path.join(dir, `${surface}-${theme}.html`)
        writeFileSync(file, page(surface, theme), 'utf8')
        await cdp.send('Page.navigate', { url: `file:///${file.replaceAll('\\', '/')}` })
        await new Promise((resolve) => setTimeout(resolve, 350))
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
        const target = path.join(OUT, `${surface}-${theme}.png`)
        writeFileSync(target, Buffer.from(shot.data, 'base64'))
        written.push(target)
      }
    }
    cdp.close()
  } finally {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    else child.kill('SIGKILL')
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 })
        break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    }
  }

  for (const file of written) console.log(path.relative(ROOT, file).replaceAll(path.sep, '/'))
}

main().catch((error) => {
  console.error(`visual-shots: ${error.message}`)
  process.exit(2)
})
