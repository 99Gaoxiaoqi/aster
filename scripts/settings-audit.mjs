#!/usr/bin/env node
/**
 * Screenshots of every settings pane from the running Aster window over CDP.
 *
 *   node scripts/settings-audit.mjs                 # docs/visual-review/settings-audit/<prefix>-<n>-<id>.png
 *   node scripts/settings-audit.mjs --prefix before
 *   node scripts/settings-audit.mjs --port 9222
 *
 * The window is the app's own renderer (a `file://.../index.html` page target), so what is
 * captured is the real DOM and the real stylesheet. The script opens settings by clicking the
 * last `.foot-icon`, then walks `.settings-nav-item` one at a time and captures the dialog.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}
const PORT = Number(arg('port', '9222'))
const PREFIX = arg('prefix', 'pane')
const WIDTH = Number(arg('width', '0'))
const HEIGHT = Number(arg('height', '0'))
const OUT = path.resolve(ROOT, arg('out', 'docs/visual-review/settings-audit'))

class Cdp {
  constructor(socket, timeoutMs = 20_000) {
    this.socket = socket
    this.timeoutMs = timeoutMs
    this.next = 1
    this.pending = new Map()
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
  }
  send(method, params = {}) {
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
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    }
    return result.result.value
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const main = async () => {
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
  const target = targets.find((entry) => entry.type === 'page' && entry.url.includes('index.html'))
  if (target === undefined) throw new Error('no index.html page target')
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', () => reject(new Error('CDP socket error')), { once: true })
  })
  const cdp = new Cdp(socket)
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  if (WIDTH > 0 && HEIGHT > 0) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
  }

  mkdirSync(OUT, { recursive: true })

  // Open settings if it is not already open, then return the nav labels in visual order.
  const opened = await cdp.eval(`(() => {
    if (document.querySelector('.settings-dialog') !== null) return true
    const feet = document.querySelectorAll('.foot-icon')
    const last = feet[feet.length - 1]
    if (last === undefined) return false
    last.click()
    return true
  })()`)
  if (!opened) throw new Error('settings could not be opened')
  await sleep(400)

  const panes = await cdp.eval(
    `Array.from(document.querySelectorAll('.settings-nav-item')).map((item) => item.textContent?.trim() ?? '')`,
  )
  if (panes.length === 0) throw new Error('no settings nav items')

  const written = []
  for (const [index, label] of panes.entries()) {
    // Re-find the item every pass: the pane switch re-renders the list.
    const id = await cdp.eval(`(() => {
      const items = document.querySelectorAll('.settings-nav-item')
      const item = items[${index}]
      if (item === undefined) return null
      item.click()
      const current = item.getAttribute('data-pane-id')
      return current
    })()`)
    await sleep(500)
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const slug = String(id ?? label).replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    const file = path.join(OUT, `${PREFIX}-${index}-${slug}.png`)
    writeFileSync(file, Buffer.from(shot.data, 'base64'))
    written.push(file)
  }
  console.log(written.map((file) => path.relative(ROOT, file).replaceAll(path.sep, '/')).join('\n'))
  socket.close()
}

main().catch((error) => {
  console.error(`settings-audit: ${error.message}`)
  process.exit(2)
})
