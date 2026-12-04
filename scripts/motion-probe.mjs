#!/usr/bin/env node
/**
 * Measure Aster's motion on the real stylesheet, off-screen.
 *
 * Why a probe instead of "it should be fine": the stylesheet is the only thing every surface shares,
 * and the two ways it can cost frames are both invisible in a diff - a transition that animates a
 * layout property, and an entrance that runs on a list long enough for each composited layer to
 * matter. Neither shows up in a unit test, and neither can be seen in a screenshot.
 *
 * What it does: builds a page that loads `src/renderer/src/styles.css` verbatim and mounts the real
 * class names (50 tab rows, a 500-row list, a dialog, an agent panel), then drives each state change
 * through Chrome's DevTools protocol. Inside the page a `longtask` PerformanceObserver and a
 * requestAnimationFrame loop record what happened; this file prints the numbers.
 *
 *   node scripts/motion-probe.mjs            # human table
 *   node scripts/motion-probe.mjs --json     # the same numbers on stdout
 *   CHROME_PATH=... node scripts/motion-probe.mjs
 *
 * It is not a gate: a headless run is a lower bound (software compositing, no GPU), and a number
 * that only ever passes is a number nobody reads. The gate for the *rules* is
 * `tests/motion.test.ts`; this exists so a delivered number can be re-measured.
 *
 * No Electron: the browser instance a person sees is never started, which is the same constraint the
 * rest of the motion work is verified under.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STYLES = readFileSync(path.join(ROOT, 'src', 'renderer', 'src', 'styles.css'), 'utf8').replace(/^\uFEFF/, '')
const TAB_COUNT = 50
const ROW_COUNT = 500
const JSON_OUT = process.argv.includes('--json')

const chromePath = () => {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter((candidate) => typeof candidate === 'string' && candidate !== '')
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  throw new Error('no Chrome found; set CHROME_PATH')
}

/** The page: real class names, no app, no preload, nothing that can answer anything. */
const html = () => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><style>${STYLES}</style></head>
<body>
<div class="shell">
  <header class="topbar"><div class="topbar-main"></div></header>
  <div class="workspace">
    <aside class="sidebar"><div class="sidebar-scroll motion-live" id="tabs"></div></aside>
    <div class="page-wrap"><div class="page" id="scroller"></div></div>
    <aside class="agent-panel" id="agent">
      <header class="agent-head"><span class="status-dot running"></span><div class="agent-title"><strong>Agent</strong></div></header>
      <div class="chat" id="chat"></div>
    </aside>
  </div>
</div>
<div id="layer"></div>
<script>
  const tabList = document.getElementById('tabs')
  const chat = document.getElementById('chat')
  const scroller = document.getElementById('scroller')
  const layer = document.getElementById('layer')

  const tabs = () => Array.from({ length: ${TAB_COUNT} }, (_, i) =>
    '<button class="tab" type="button"><span class="tab-icon"><span class="tab-dot"></span></span>' +
    '<span class="tab-title">Tab ' + (i + 1) + '</span><span class="tab-close">x</span></button>').join('')
  const rows = () => Array.from({ length: ${ROW_COUNT} }, (_, i) =>
    '<a class="newtab-row" href="#"><span class="newtab-title">Row ' + (i + 1) + '</span></a>').join('')
  const messages = () => Array.from({ length: 40 }, (_, i) =>
    '<article class="message assistant"><div class="message-body">Reply ' + (i + 1) + '</div></article>').join('')

  tabList.innerHTML = tabs()
  chat.innerHTML = messages()
  const list = document.createElement('div')
  list.className = 'newtab-list'
  list.style.cssText = 'height:600px;overflow:auto'
  list.innerHTML = rows()
  scroller.appendChild(list)

  const measure = async (frames, mutate) => {
    const long = []
    const observer = new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) long.push(entry.duration)
    })
    observer.observe({ type: 'longtask', buffered: false })
    const deltas = []
    let last = performance.now()
    for (let i = 0; i < frames; i += 1) {
      if (mutate) mutate(i)
      await new Promise((resolve) => requestAnimationFrame((stamp) => { deltas.push(stamp - last); last = stamp; resolve() }))
    }
    observer.disconnect()
    const sorted = deltas.slice(2).sort((a, b) => a - b)
    const at = (quantile) => sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * quantile))]
    return {
      frames: sorted.length,
      p50: +at(0.5).toFixed(1),
      p95: +at(0.95).toFixed(1),
      max: +(sorted[sorted.length - 1] ?? 0).toFixed(1),
      over20: sorted.filter((delta) => delta > 20).length,
      over50: sorted.filter((delta) => delta > 50).length,
      longTasks: long.length,
      longTaskMs: +long.reduce((sum, value) => sum + value, 0).toFixed(1)
    }
  }

  window.probe = async (name) => {
    if (name === 'entrance') {
      return measure(50, (i) => {
        if (i === 0) tabList.innerHTML = tabs()
      })
    }
    if (name === 'hover') {
      const nodes = Array.from(tabList.children)
      return measure(90, (i) => nodes.forEach((node, index) => node.classList.toggle('active', index % ${TAB_COUNT} === i % ${TAB_COUNT})))
    }
    if (name === 'scroll') {
      const max = list.scrollHeight - list.clientHeight
      return measure(120, (i) => { list.scrollTop = Math.round((max * i) / 119) })
    }
    if (name === 'overlay') {
      return measure(90, (i) => {
        if (i % 18 === 0) {
          layer.innerHTML = '<div class="overlay"><div class="dialog"><h2>Settings</h2><p>Body</p></div></div>'
        } else if (i % 18 === 9) {
          layer.innerHTML = ''
        }
      })
    }
    if (name === 'entrance-check') {
      tabList.innerHTML = ''
      await new Promise((resolve) => requestAnimationFrame(resolve))
      tabList.innerHTML = tabs()
      const first = tabList.querySelector('.tab')
      await new Promise((resolve) => requestAnimationFrame(resolve))
      const during = getComputedStyle(first).opacity
      await new Promise((resolve) => setTimeout(resolve, 260))
      const after = getComputedStyle(first).opacity
      return { during, after }
    }
    if (name === 'agent') {
      return measure(50, (i) => { if (i === 0) chat.innerHTML = messages() })
    }
    throw new Error('unknown scenario ' + name)
  }

  window.motionDurations = () => {
    const tab = tabList.querySelector('.tab')
    const toast = document.createElement('div')
    toast.className = 'toast leaving'
    layer.appendChild(toast)
    const styleOf = (node, property) => getComputedStyle(node)[property]
    const result = {
      tabTransition: styleOf(tab, 'transitionDuration'),
      tabProperty: styleOf(tab, 'transitionProperty'),
      toastAnimation: styleOf(toast, 'animationDuration'),
      statusAnimation: styleOf(document.querySelector('.status-dot'), 'animationDuration'),
      token: getComputedStyle(document.documentElement).getPropertyValue('--motion-hover').trim(),
      tabProperty: styleOf(tab, 'transitionProperty')
    }
    toast.remove()
    return result
  }
  window.ready = true
</script>
</body>
</html>`

/** A tiny CDP client: one socket, sequential ids, promise per reply. */
class Cdp {
  constructor(socket) {
    this.socket = socket
    this.next = 1
    this.pending = new Map()
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.id === undefined) return
      const waiter = this.pending.get(message.id)
      if (waiter === undefined) return
      this.pending.delete(message.id)
      if (message.error) waiter.reject(new Error(message.error.message))
      else waiter.resolve(message.result)
    })
  }
  send(method, params = {}) {
    const id = this.next++
    this.socket.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }
  close() {
    this.socket.close()
  }
}

const waitForPort = async (file, deadline) => {
  for (;;) {
    if (existsSync(file)) {
      const [port] = readFileSync(file, 'utf8').trim().split('\n')
      if (port) return Number(port)
    }
    if (Date.now() > deadline) throw new Error('Chrome never wrote DevToolsActivePort')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const evaluate = async (cdp, expression) => {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? 'page threw')
  return result.result.value
}

const main = async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aster-motion-'))
  const page = path.join(dir, 'probe.html')
  writeFileSync(page, html(), 'utf8')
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
      'about:blank'
    ],
    { stdio: 'ignore' }
  )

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
    await cdp.send('Page.navigate', { url: `file:///${page.replaceAll('\\', '/')}` })

    const deadline = Date.now() + 10_000
    while ((await evaluate(cdp, 'window.ready === true').catch(() => false)) !== true) {
      if (Date.now() > deadline) throw new Error('probe page never became ready')
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await new Promise((resolve) => setTimeout(resolve, 300))

    const results = {}
    for (const name of ['entrance', 'hover', 'scroll', 'overlay', 'agent']) {
      results[name] = await evaluate(cdp, `window.probe(${JSON.stringify(name)})`)
    }
    const motion = await evaluate(cdp, 'window.motionDurations()')
    const entrance = await evaluate(cdp, `window.probe('entrance-check')`)

    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    })
    const reduced = {
      measurements: await evaluate(cdp, `window.probe('entrance')`),
      durations: await evaluate(cdp, 'window.motionDurations()')
    }

    const report = {
      browser: await evaluate(cdp, 'navigator.userAgent'),
      viewport: await evaluate(cdp, '({ width: innerWidth, height: innerHeight })'),
      tabs: TAB_COUNT,
      rows: ROW_COUNT,
      results,
      motion,
      entrance,
      reduced
    }
    cdp.close()

    if (JSON_OUT) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      const line = (name, m) =>
        `${name.padEnd(9)} frames ${String(m.frames).padStart(3)}  p50 ${String(m.p50).padStart(5)}ms  p95 ${String(m.p95).padStart(5)}ms  max ${String(m.max).padStart(5)}ms  >20ms ${String(m.over20).padStart(2)}  >50ms ${String(m.over50).padStart(2)}  longtasks ${m.longTasks} (${m.longTaskMs}ms)`
      console.log(`Aster motion probe - headless Chrome, software compositing (a lower bound)\n`)
      console.log(`stylesheet: src/renderer/src/styles.css, ${TAB_COUNT} tabs, ${ROW_COUNT} rows\n`)
      for (const [name, m] of Object.entries(results)) console.log(line(name, m))
      console.log(`\ncomputed durations: ${JSON.stringify(motion)}`)
      console.log(`entrance sample:    ${JSON.stringify(entrance)} (opacity one frame in, after 260ms)`)
      console.log(`reduced motion:     ${JSON.stringify(reduced.durations)}`)
      console.log(line('reduced', reduced.measurements))
    }
  } finally {
    // Chrome's profile is locked while any of its children still run. `kill()` on the launcher is not
    // enough on Windows: the tree has to go, or the temp directory is left holding a locked cache.
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    else child.kill('SIGKILL')
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 })
        break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
  }
}

main().catch((error) => {
  console.error(`motion-probe: ${error.message}`)
  process.exit(2)
})
