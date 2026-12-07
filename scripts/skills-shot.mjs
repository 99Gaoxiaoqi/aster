#!/usr/bin/env node
/**
 * One screenshot of the Skills pane, from the real window over CDP.
 *
 *   node scripts/skills-shot.mjs --out docs/visual-review/skills-kaze --prefix before --port 9333
 *
 * The window is the app's own renderer, so this captures the real DOM and stylesheet rather than a
 * fixture. Settings is opened by clicking the last footer icon, then the `skills` nav item by its
 * label; a pane that moves is a failure here, not a silently wrong picture.
 *
 * The capture is the window's own 1440x920 at 1x through `Page.captureScreenshot`. A 2x override hung
 * the screenshot call on this Electron build, so the scale is explicit and the width is the review's.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}
const PORT = Number(arg('port', '9333'))
const OUT = path.resolve(ROOT, arg('out', 'docs/visual-review/skills-kaze'))
const PREFIX = arg('prefix', 'skills')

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
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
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
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false })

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

  const clicked = await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll('.settings-nav-item'))
    const item = items.find((entry) => ["技能", "Skills"].includes((entry.textContent ?? "").trim()))
    if (item === undefined) return false
    item.click()
    return true
  })()`)
  if (!clicked) throw new Error("no skills pane in the settings navigation")
  await sleep(700)

  mkdirSync(OUT, { recursive: true })
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const file = path.join(OUT, `${PREFIX}.png`)
  writeFileSync(file, Buffer.from(shot.data, 'base64'))
  console.log(path.relative(ROOT, file).replaceAll(path.sep, '/'))
  socket.close()
}

main().catch((error) => {
  console.error(`skills-shot: ${error.message}`)
  process.exit(2)
})
