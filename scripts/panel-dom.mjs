#!/usr/bin/env node
/**
 * A structural reading of the agent panel, from the real renderer, in a state this script poses itself.
 *
 *   node scripts/panel-dom.mjs --state messages --out /tmp/dom/messages.json --port 9499
 *
 * Why this exists beside `panel-shot.mjs`: on this machine every screenshot channel returns the same blank
 * frame (see `docs/verification-backlog.md` §Z), so a pixel comparison cannot tell a moved panel from an
 * unmoved one. `Runtime.evaluate` still works, so the half of "did it change" that is *structure* can still
 * be measured: how many messages, tool rows, cards and queue items are on screen, where the panel and the
 * composer are, which of them are visible, and how tall the scroller is.
 *
 * What this cannot see, and does not claim to: colour, font rasterisation, 2px spacing, stacking order.
 * Those stay in §Z as uncovered.
 *
 * The output is byte-identical for the same state, so two runs diff to nothing and a move diffs to exactly what
 * changed: keys are written in a fixed order (not sorted - sorting would turn every future field addition into a
 * whole-file diff), boxes are rounded, and nothing in it is a timestamp or a per-run id.
 */
import { mkdirSync, writeFileSync, writeSync } from 'node:fs'
import path from 'node:path'

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}
const PORT = Number(arg('port', '9499'))
const STATE = arg('state', 'empty')
const OUT = path.resolve(arg('out', `panel-${STATE}.json`))
const DRAFT = arg('draft', 'A draft that has to be on screen under the card')
const STATES = ['empty', 'messages', 'tools', 'typing']
const CONTROL = arg('control', 'none')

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

const SUMMARY = `(() => {
  const rect = (element) => {
    if (element === null) return null
    const r = element.getBoundingClientRect()
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
  }
  const style = (element) => {
    if (element === null) return null
    const cs = getComputedStyle(element)
    return { display: cs.display, visibility: cs.visibility, opacity: cs.opacity }
  }
  const all = (selector) => Array.from(document.querySelectorAll(selector))
  const panel = document.querySelector('.agent-panel')
  const scroller = document.querySelector('.agent-panel .messages, .agent-panel [class*="messages"], .agent-panel')
  const messages = all('.agent-panel .message')
  return {
    state: {
      viewport: { w: innerWidth, h: innerHeight },
      scroll: scroller === null ? null : { scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight }
    },
    counts: {
      messages: messages.length,
      userMessages: messages.filter((m) => m.classList.contains('user')).length,
      assistantMessages: messages.filter((m) => m.classList.contains('assistant')).length,
      toolRows: all('.agent-panel .message.tool').length,
      toolErrors: all('.agent-panel .message.tool.error').length,
      cards: all('.agent-panel .skill-card').length,
      queueItems: all('.agent-panel .queue-item').length,
      welcomeBlocks: all('.agent-panel .welcome-block').length,
      emptyState: messages.length === 0 && panel !== null,
    },
    elements: {
      panel: { rect: rect(panel), style: style(panel) },
      scroller: { rect: rect(scroller), style: style(scroller) },
      composer: { rect: rect(document.querySelector('.agent-panel .composer')), style: style(document.querySelector('.agent-panel .composer')) },
      lastMessage: { rect: rect(messages[messages.length - 1] ?? null) },
      textarea: {
        rect: rect(document.querySelector('.agent-panel .composer textarea')),
        value: document.querySelector('.agent-panel .composer textarea')?.value ?? '',
        hasDraft: (document.querySelector('.agent-panel .composer textarea')?.value ?? '') !== ''
      }
    }
  }
})()`

/**
 * Which document this reading came from.
 *
 * A reading that says "the panel is not there" cannot be told apart from "the document is not the one
 * I posed" without this: a reload leaves `#root` empty for 21-101 ms (measured, 9/9 boots), and a
 * discarded-then-reloaded page looks the same as a torn-down tree. `timeOrigin` is that document's
 * birthday and `wasDiscarded` says whether the browser rebuilt it from scratch, so both name the
 * document instead of the state - which is the half a structural reading cannot see.
 *
 * It goes to stderr, never into the JSON: the JSON's contract is "the same state reads byte-identically",
 * and a timestamp in it would break the negative control (two independent calls, `cmp` identical).
 */
let fingerprint = null

const readFingerprint = async (cdp) => {
  try {
    const fresh = await cdp.eval(`({ origin: performance.timeOrigin, discarded: document.wasDiscarded === true })`)
    if (fresh !== null && typeof fresh === 'object' && typeof fresh.origin === 'number') fingerprint = fresh
  } catch {
    // Mid-navigation the evaluation can fail; the value read at connect still names the document.
  }
}

const emitFingerprint = () => {
  const doc = fingerprint === null ? 'unknown' : String(fingerprint.origin)
  const discarded = fingerprint === null ? 'unknown' : String(fingerprint.discarded)
  // writeSync, not console.error: every path below ends in process.exit(), and a piped stderr is
  // asynchronous - the one line this exists for must not be the line that gets dropped.
  writeSync(2, `panel-dom: doc=${doc} discarded=${discarded}${String.fromCharCode(10)}`)
}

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
  await readFingerprint(cdp)

  const available = await cdp.eval('typeof window.__asterPanelFixture')
  if (available !== 'function') throw new Error(`window.__asterPanelFixture is ${available}: build with ASTER_PANEL_FIXTURE=1`)

  const posed = await cdp.eval(`window.__asterPanelFixture(${JSON.stringify(STATE === 'typing' ? 'messages' : STATE)})`)
  if (typeof posed !== 'string') throw new Error('the scene setter did not answer')
  await sleep(500)

  if (STATE === 'typing') {
    const focused = await cdp.eval(`(() => { const a = document.querySelector('.composer textarea'); if (a === null) return false; a.focus(); return document.activeElement === a })()`)
    if (!focused) throw new Error('the composer textarea did not take focus')
    await cdp.send('Input.insertText', { text: DRAFT })
    await sleep(300)
  }

  let undo = () => {}
  if (CONTROL === 'remove-message') {
    // Through the fixture, which owns the store: a node removed by hand is never put back by a re-pose
    // (React still believes six are there), so that removal would be permanent - measured 6 -> 5 -> **5**.
    const removed = await cdp.eval(`(() => (typeof window.__asterPanelDropMessage === 'function' ? window.__asterPanelDropMessage() : -1))()`)
    if (removed < 0) throw new Error('the fixture has no __asterPanelDropMessage: rebuild with ASTER_PANEL_FIXTURE=1')
    await sleep(150)
  } else if (CONTROL === 'panel-width') {
    // A temporary style, not a store value: the next reading in this window must be back at the real width.
    // (Measured before this: `--control panel-width` left the panel at 392 for every later run.)
    await cdp.eval(`(() => { const panel = document.querySelector('.agent-panel'); if (panel === null) return 'missing'; panel.dataset.wasWidth = panel.style.width; panel.style.width = (panel.getBoundingClientRect().width + 12) + 'px'; return 'widened' })()`)
    undo = async () => {
      await cdp.eval(`(() => { const panel = document.querySelector('.agent-panel'); if (panel === null) return 'missing'; panel.style.width = panel.dataset.wasWidth ?? ''; delete panel.dataset.wasWidth; return 'restored' })()`)
    }
    await sleep(150)
  } else if (CONTROL !== 'none') {
    throw new Error('--control must be one of none | remove-message | panel-width')
  }

  const summary = await cdp.eval(SUMMARY)
  await undo()
  summary.state = { ...summary.state, state: STATE, posed, control: CONTROL }

  // The worst regression is the one that reads as data: a panel that is not in the page produced
  // {"messages":0} and exit 0 once, which is indistinguishable from an empty state. Say it instead.
  if (summary.elements.panel.rect === null || summary.counts.messages === null) {
    await readFingerprint(cdp)
    emitFingerprint()
    console.error('panel-dom: the panel is not in the page; this reading means nothing')
    process.exit(2)
  }

  mkdirSync(path.dirname(OUT), { recursive: true })
  // One call writes one file. There is deliberately no `--repeat`: reading the same in-memory summary
  // twice is not a control, because the second write cannot disagree with the first. A negative control
  // is two independent calls and `cmp` on the two files - see docs/panel-fixture.md.
  writeFileSync(OUT, JSON.stringify(summary, null, 2) + String.fromCharCode(10))
  console.log(path.relative(process.cwd(), OUT).replaceAll(path.sep, '/'))
  console.log(JSON.stringify(summary.counts))
  console.log('control=' + CONTROL + ' hasDraft=' + summary.elements.textarea.hasDraft)
  await readFingerprint(cdp)
  emitFingerprint()
  socket.close()
}

main().catch((error) => {
  emitFingerprint()
  console.error(`panel-dom: ${error.message}`)
  process.exit(2)
})
