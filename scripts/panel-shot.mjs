#!/usr/bin/env node
/**
 * One screenshot of the agent panel, from the real renderer, in a state the capture script poses itself.
 *
 *   node scripts/panel-shot.mjs --state messages --out /tmp/shots/messages.png --port 9499
 *   node scripts/panel-shot.mjs --state typing   --out /tmp/shots/typing.png   --port 9499
 *   node scripts/panel-shot.mjs --state empty    --out /tmp/shots/empty.png    --port 9499 --control
 *
 * The window is the app's own renderer, so this captures the real DOM and the real stylesheet rather than
 * a fixture - the thing `scripts/visual-shots.mjs` cannot do, because its class list is copied by hand and
 * therefore produces the same picture whether the component changed or not.
 *
 * Requires a build made with `ASTER_PANEL_FIXTURE=1` and an app started with `--remote-debugging-port`,
 * e.g. (PowerShell) `ASTER_USER_DATA=<temp> ; node_modules\electron\dist\electron.exe . --remote-debugging-port=9499`.
 *
 * `--control` takes a second shot after nudging `.agent-queue`'s padding by 2px and reports whether the
 * two are byte-different. A method that cannot see a 2px change proves nothing about a 1px one: the zero
 * it reports is a property of this script, not of the tree.
 */
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}
const PORT = Number(arg('port', '9499'))
const STATE = arg('state', 'empty')
const OUT = path.resolve(arg('out', `panel-${STATE}.png`))
const CONTROL = process.argv.includes('--control')
const DRAFT = arg('draft', 'A draft that has to be on screen under the card')
const STATES = ['empty', 'messages', 'tools', 'typing']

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

  async shot(file) {
    const capture = await this.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(file, Buffer.from(capture.data, 'base64'))
    return file
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16)

const main = async () => {
  if (!STATES.includes(STATE)) throw new Error(`--state must be one of ${STATES.join(', ')}`)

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

  const available = await cdp.eval('typeof window.__asterPanelFixture')
  if (available !== 'function') {
    throw new Error(`window.__asterPanelFixture is ${available}: this build has no scene setter (build with ASTER_PANEL_FIXTURE=1)`)
  }
  const posed = await cdp.eval(`window.__asterPanelFixture(${JSON.stringify(STATE === 'typing' ? 'messages' : STATE)})`)
  if (posed !== (STATE === 'typing' ? 'messages' : STATE)) throw new Error(`the scene setter answered ${String(posed)}`)
  await sleep(500)

  if (STATE === 'typing') {
    // The draft lives in the composer's own state, so it can only arrive through a real input event.
    const focused = await cdp.eval(`(() => {
      const area = document.querySelector('.composer textarea')
      if (area === null) return false
      area.focus()
      return document.activeElement === area
    })()`)
    if (!focused) throw new Error('the composer textarea did not take focus')
    await cdp.send('Input.insertText', { text: DRAFT })
    await sleep(300)
    const hasDraft = await cdp.eval(`document.querySelector('.composer textarea')?.value ?? ''`)
    if (hasDraft !== DRAFT) throw new Error(`the draft did not land in the composer: ${JSON.stringify(hasDraft)}`)
    const hasCard = await cdp.eval(`document.querySelector('.skill-question-card, .card, [class*="card"]') !== null`)
    if (!hasCard) throw new Error('the card is not on screen: this shot cannot show "draft and card together"')
  }

  mkdirSync(path.dirname(OUT), { recursive: true })
  const shot = await cdp.shot(OUT)
  console.log(`${path.basename(shot)} state=${STATE} sha256=${digest(shot)}`)

  if (CONTROL) {
    const nudged = await cdp.eval(`(() => {
      const queue = document.querySelector('.agent-queue')
      if (queue === null) return 'no .agent-queue in this state'
      const style = getComputedStyle(queue)
      queue.style.padding = (parseFloat(style.paddingTop || '0') + 2) + 'px'
      return 'nudged'
    })()`)
    await sleep(200)
    const controlFile = OUT.replace(/\.png$/, '-control.png')
    const controlShot = await cdp.shot(controlFile)
    const same = digest(controlShot) === digest(shot)
    console.log(`${path.basename(controlShot)} control=${nudged} sha256=${digest(controlShot)} identical=${same}`)
    if (nudged !== 'nudged') throw new Error(`the positive control could not run: ${nudged}`)
    if (same) throw new Error('a 2px change produced an identical screenshot: this capture cannot see small differences')
  }

  socket.close()
}

main().catch((error) => {
  console.error(`panel-shot: ${error.message}`)
  process.exit(2)
})
