#!/usr/bin/env node
/**
 * A structural + computed-style snapshot of the real renderer, for comparing a UI change against a baseline.
 *
 *   node scripts/render-snapshot.mjs --target chrome --out D:/tmp/snap          # reading A only
 *   node scripts/render-snapshot.mjs --target chrome --out D:/tmp/snap --all    # A + B + C + D, one window
 *   SNAPSHOT_PREPARE='(async () => ({ ok: true }))()' node …                    # prepare a real page first
 *
 * Why this exists beside `panel-shot.mjs` / `panel-dom.mjs`: `#183` measured that the pixel channel on this
 * machine only captures composited layers, so a screenshot cannot answer "did the UI change". What is left is
 * structure (`outerHTML`) and computed style - both read from the same page, in one run, into two files a plain
 * `diff` can compare:
 *
 *   <out>/<reading>/snapshot.html   normalized DOM (whitelist attributes, sorted classes, id/time placeholders)
 *   <out>/<reading>/computed.json   stable path -> whitelisted computed properties, for every element with a class
 *   <out>/<reading>/meta.json       what was captured (target, root, viewport, control) - not compared
 *
 * The normalization is a **whitelist**, not a blacklist: a blacklist is always missing one attribute. A new
 * attribute has to be added here on purpose, which is the review. React's fiber/props pointers need no rule -
 * they are JS properties, not DOM attributes, so `outerHTML` cannot contain them. Values a run can shuffle
 * (uuid, ISO time, clock time, "3 minutes ago") are replaced with placeholders.
 *
 * Four readings, and the script judges itself (exit 1 if any fails):
 *   A  same state twice   snapshot.html and computed.json byte-identical        (the ruler does not shake)
 *   B  padding +1px       computed.json changes, and undo restores a1 exactly   (it can see a style change)
 *   C  one wrapper div    snapshot.html changes, and undo restores a1 exactly   (it can see a structure change)
 *   D  wait 3s + hover    neither changes                                        (it does not call noise a change)
 *
 * The "undo restores a1 exactly" half is not decoration: B and C run in the same already-settled state as A,
 * so an undo that does not fully restore silently contaminates every later reading. Comparing after undo is the
 * only reading that distinguishes "the control worked" from "the control left something behind".
 * (Added on request; first verified at the next run - it has not been exercised against a real window yet.)
 *
 * Two limits, stated here because a snapshot is only evidence inside them.
 *
 * 1. "Settled" is a heuristic, not a signal. Measured: the app applies engine discovery a couple of seconds
 *    after the shell paints, which flipped the model label `gpt-4.1-mini` -> `Claude Code · 默认` and added
 *    four nodes. A short quiet window read that as a settled state and made reading D fail on a state that
 *    was simply not the app's first settled one. The fix here is "unchanged for 3 s, at least 4 s in total",
 *    which is still **an observation of this machine at this speed** - a slower box can settle later. The
 *    right fix is a ready signal (a `data-shell-ready` attribute, or a fixture exposing the store), and no
 *    such signal exists today: the renderer writes no dataset marker and does not expose its store outside
 *    fixture builds. Adding one is a product change, so it is not in this cut.
 * 2. The snapshot depends on **which CLIs this machine detects**. The model label above is the app reporting
 *    what it found on this box; comparing snapshots taken on two machines reports that difference as a UI
 *    change. Use it for before/after on one machine, never across machines.
 *
 * Exit codes: 0 all readings behaved · 1 a reading did not behave · 2 capture failed · 3 the root had no nodes.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}
const flag = (name) => process.argv.includes(`--${name}`)

const TARGET = arg('target', 'shell')
const OUT = path.resolve(arg('out', `snapshot-${TARGET}`))
const ROOT_SELECTOR = arg('root', TARGET === 'panel' ? '.agent-panel' : 'body')
const CONTROL_SELECTOR = arg('control-selector', TARGET === 'panel' ? '.agent-panel .composer, .agent-panel' : '.topbar, .sidebar')
const PORT_TIMEOUT_MS = Number(arg('port-timeout', '30000'))
const READY_TIMEOUT_MS = Number(arg('ready-timeout', '25000'))
const VIEWPORT = { width: Number(arg('width', '1200')), height: Number(arg('height', '800')) }
const ALL = flag('all')
const KEEP_USER_DATA = flag('keep-user-data')
// Optional async JS run after the root exists and before the settle/capture. A UI cut that only differs on a
// real page can prepare that page here; the expression must resolve to { ok: true }. It changes no capture
// rule, and an empty value is the previous behaviour.
const PREPARE = process.env.SNAPSHOT_PREPARE ?? ''

const REPO = process.cwd()
const ELECTRON =
  process.platform === 'win32'
    ? path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe')
    : path.join(REPO, 'node_modules', '.bin', 'electron')

class Cdp {
  constructor(socket, timeoutMs = 25_000) {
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

/** A cheap signature of the root; a run that is still loading changes it within one sample. */
const SIGNATURE = (root) => `(() => {
  const element = document.querySelector(${JSON.stringify(root)})
  if (element === null) return 'absent'
  return [element.querySelectorAll('*').length, element.innerHTML.length, document.querySelectorAll('.agent-panel *').length, document.title.length].join(':')
})()`

const SNAPSHOT = (rootSelector) => `(() => {
  const ROOT = document.querySelector(${JSON.stringify(rootSelector)})
  if (ROOT === null) return { error: 'root-not-found', root: ${JSON.stringify(rootSelector)} }

  const html = document.documentElement
  const KEEP = new Set(['class', 'role', 'type', 'disabled', 'hidden', 'value', 'placeholder', 'href', 'alt', 'title', 'lang', 'dir',
    'aria-hidden', 'aria-expanded', 'aria-selected', 'aria-checked', 'aria-disabled', 'aria-label', 'aria-live', 'aria-busy',
    'data-testid', 'data-state', 'data-kind', 'data-empty'])
  const STYLE_KEEP = ['display', 'position', 'visibility', 'opacity', 'z-index', 'overflow-x', 'overflow-y',
    'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-self', 'gap', 'box-sizing',
    'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius',
    'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style',
    'line-height', 'letter-spacing', 'text-align', 'text-transform', 'white-space', 'text-overflow', 'cursor']

  const scrub = (text) => String(text)
    .replace(/\\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\\b/g, '<UUID>')
    .replace(/\\b\\d{4}-\\d{2}-\\d{2}T[\\d:.]+(?:Z|[+-]\\d{2}:?\\d{2})?\\b/g, '<ISO>')
    .replace(/\\b\\d{1,2}:\\d{2}(?::\\d{2})?\\b/g, '<TIME>')
    .replace(/\\b\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}\\b/g, '<DATE>')
    .replace(/(?:\\u521a\\u521a|\\bjust now\\b)/g, '<REL>')
    .replace(/\\b\\d+\\s*(?:\\u79d2|\\u5206\\u949f|\\u5c0f\\u65f6|\\u5929|seconds?|minutes?|hours?|days?)\\s*(?:\\u524d|ago)\\b/g, '<REL>')
    .replace(/\\b\\d+\\s*ms\\b/g, '<DURATION>')

  const attrs = (element) => {
    const out = []
    for (const attribute of Array.from(element.attributes)) {
      if (!KEEP.has(attribute.name)) continue
      let value = attribute.value
      if (attribute.name === 'class') value = value.split(/\\s+/).filter(Boolean).sort().join(' ')
      if (attribute.name === 'value' || attribute.name === 'title' || attribute.name === 'aria-label') value = scrub(value)
      out.push(attribute.name + '="' + value.replace(/"/g, '&quot;') + '"')
    }
    return out.sort()
  }

  const PATH = (element) => {
    const parts = []
    let node = element
    while (node !== null && node !== ROOT.parentElement && node.nodeType === 1) {
      const parent = node.parentElement
      const index = parent === null ? 0 : Array.from(parent.children).indexOf(node)
      parts.unshift(node.tagName.toLowerCase() + ':' + index)
      node = parent
    }
    return parts.join('/')
  }

  const lines = []
  const styles = {}
  const walk = (node, depth) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        const text = child.nodeValue.replace(/\\s+/g, ' ').trim()
        if (text !== '') lines.push('  '.repeat(depth) + '"' + scrub(text) + '"')
        continue
      }
      if (child.nodeType !== 1) continue
      const tag = child.tagName.toLowerCase()
      const list = attrs(child)
      lines.push('  '.repeat(depth) + '<' + tag + (list.length ? ' ' + list.join(' ') : '') + '>')
      if (child.classList.length > 0) {
        const cs = getComputedStyle(child)
        const entry = {}
        for (const property of STYLE_KEEP) entry[property] = cs.getPropertyValue(property)
        styles[PATH(child)] = entry
      }
      walk(child, depth + 1)
      lines.push('  '.repeat(depth) + '</' + tag + '>')
    }
  }
  lines.push('<root selector="' + ${JSON.stringify(rootSelector)} + '" lang="' + scrub(html.lang || '') + '" dir="' + (html.dir || '') + '">')
  walk(ROOT, 1)
  lines.push('</root>')

  return {
    html: lines.join('\\n') + '\\n',
    computed: styles,
    counts: { nodes: lines.length, styled: Object.keys(styles).length }
  }
})()`

const CONTROL_SCRIPTS = {
  padding: (selector) => `(() => {
    const target = document.querySelector(${JSON.stringify(selector)})
    if (target === null) return { ok: false, why: 'no element for the selector' }
    const measured = parseFloat(getComputedStyle(target).paddingTop) || 0
    target.setAttribute('data-snapshot-padding', target.style.padding)
    target.style.padding = (measured + 1) + 'px'
    return { ok: true, measuredPaddingTop: measured }
  })()`,
  wrap: (selector) => `(() => {
    const target = document.querySelector(${JSON.stringify(selector)})
    if (target === null) return { ok: false, why: 'no element for the selector' }
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-snapshot-wrapper', '')
    target.parentNode.insertBefore(wrapper, target)
    wrapper.appendChild(target)
    return { ok: true }
  })()`,
  noise: () => `(async () => {
    const target = document.querySelector('.topbar, .agent-panel, body')
    if (target !== null) {
      target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    }
    await new Promise((resolve) => setTimeout(resolve, 3000))
    if (target !== null) {
      target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
      target.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
    }
    return { ok: true, waitedMs: 3000 }
  })()`
}

const UNDO = {
  padding: (selector) => `(() => {
    const target = document.querySelector(${JSON.stringify(selector)})
    if (target === null) return 'missing'
    target.style.padding = target.getAttribute('data-snapshot-padding') ?? ''
    target.removeAttribute('data-snapshot-padding')
    return 'restored'
  })()`,
  wrap: () => `(() => {
    const wrapper = document.querySelector('[data-snapshot-wrapper]')
    if (wrapper === null) return 'nothing-to-undo'
    const child = wrapper.firstElementChild
    wrapper.parentNode.insertBefore(child, wrapper)
    wrapper.remove()
    return 'restored'
  })()`
}

const findPort = async (userDataDir, deadline) => {
  const file = path.join(userDataDir, 'DevToolsActivePort')
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const [port] = readFileSync(file, 'utf8').split(/\r?\n/)
      if (port && Number(port) > 0) return Number(port)
    }
    await sleep(120)
  }
  throw new Error(`the app never wrote ${file}`)
}

const waitForPage = async (port, deadline) => {
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      const target = targets.find((entry) => entry.type === 'page' && String(entry.url).includes('index.html'))
      if (target !== undefined) return target
    } catch {
      // The endpoint answers only once the inspector is up; a refused connection here means "not yet".
    }
    await sleep(150)
  }
  throw new Error(`no index.html page target appeared on port ${port}`)
}

/**
 * Wait until the root stops changing, instead of waiting a fixed time.
 *
 * Measured before this existed: two runs of the same build, 300 ms after the root appeared, gave 348 and 381
 * nodes - `"空间"` in one and `"空间 1"` in the other, and a `disabled` that had not been applied yet. A fixed
 * wait is a guess about how long the app's own IPC takes; a stable signature is an observation of it.
 *
 * A short quiet window was not enough either: with 3 samples (~600 ms) a run settled, and then the model label
 * switched `gpt-4.1-mini` -> `Claude Code · 默认` two seconds later as engine discovery answered - which made
 * reading D ("wait 3 s, nothing changes") fail on a state that was simply not the app's first settled state.
 * So quiet means "unchanged for 3 s", with at least 4 s of total settle time, and a cap that reports a timeout.
 */
const waitForQuiet = async (cdp, root, { stableMs = 3_000, minSettleMs = 4_000, sampleMs = 200, capMs = 25_000 } = {}) => {
  const started = Date.now()
  const deadline = started + capMs
  let last = null
  let lastChangeAt = started
  let samples = 0
  while (Date.now() < deadline) {
    const signature = await cdp.eval(SIGNATURE(root))
    samples += 1
    const now = Date.now()
    if (signature !== last) {
      last = signature
      lastChangeAt = now
    } else if (now - lastChangeAt >= stableMs && now - started >= minSettleMs) {
      return { signature, samples, quietAfterMs: now - started }
    }
    await sleep(sampleMs)
  }
  return { signature: last, samples, timedOut: true }
}

const capture = async (cdp, root) => {
  const snapshot = await cdp.eval(SNAPSHOT(root))
  if (snapshot?.error !== undefined) return { error: snapshot.error }
  return snapshot
}

/** The first line that differs, so a failing reading points somewhere instead of saying "changed". */
const firstDiff = (a, b) => {
  const left = a.split('\n')
  const right = b.split('\n')
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    if (left[i] !== right[i]) return { line: i + 1, left: left[i] ?? '(eof)', right: right[i] ?? '(eof)' }
  }
  return null
}

const write = (dir, snapshot, meta) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'snapshot.html'), snapshot.html)
  writeFileSync(path.join(dir, 'computed.json'), JSON.stringify(snapshot.computed, null, 2) + String.fromCharCode(10))
  writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + String.fromCharCode(10))
}

const readDir = (dir) => ({
  html: readFileSync(path.join(dir, 'snapshot.html'), 'utf8'),
  computed: readFileSync(path.join(dir, 'computed.json'), 'utf8')
})

const main = async () => {
  if (!existsSync(ELECTRON)) throw new Error(`no electron at ${ELECTRON}; run npm install`)
  if (!existsSync(path.join(REPO, 'out', 'main', 'index.js'))) throw new Error('no build in out/; run npm run build first')

  const userData = mkdtempSync(path.join(os.tmpdir(), 'aster-snapshot-'))
  const child = spawn(ELECTRON, ['.', '--remote-debugging-port=0'], {
    cwd: REPO,
    env: { ...process.env, ASTER_USER_DATA: userData },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let log = ''
  child.stdout.on('data', (chunk) => { log += chunk })
  child.stderr.on('data', (chunk) => { log += chunk })

  const stop = async () => {
    // Wait for the process to actually leave before touching its profile: kill() only asks, and a profile
    // whose files are still open makes rmSync fail - measured once, one `aster-snapshot-*` directory was left
    // behind by a run whose exit path did not await the child.
    if (child.exitCode === null) {
      child.kill()
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 5000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    await sleep(300)
    if (!KEEP_USER_DATA) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          rmSync(userData, { recursive: true, force: true })
          break
        } catch {
          // A busy profile is not this run's failure; retried, then left for the caller to see in meta.json.
          await sleep(400)
        }
      }
    }
  }

  try {
    const port = await findPort(userData, Date.now() + PORT_TIMEOUT_MS)
    const target = await waitForPage(port, Date.now() + READY_TIMEOUT_MS)
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(new Error('CDP socket error')), { once: true })
    })
    const cdp = new Cdp(socket)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')

    // A pinned viewport makes the reading independent of the window's real geometry: the same build otherwise
    // reads differently maximised than at 800px, which is not a UI change.
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, deviceScaleFactor: 1, mobile: false })
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await cdp.eval(`(() => {
      const style = document.createElement('style')
      style.id = 'snapshot-freeze'
      style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; caret-color: transparent !important; }'
      document.head.appendChild(style)
      return 'frozen'
    })()`)

    const deadline = Date.now() + READY_TIMEOUT_MS
    for (;;) {
      const ready = await cdp.eval(`!!document.querySelector(${JSON.stringify(ROOT_SELECTOR)})`)
      if (ready === true) break
      if (Date.now() > deadline) throw new Error(`root ${ROOT_SELECTOR} never appeared`)
      await sleep(150)
    }
    if (PREPARE !== '') {
      const prepared = await cdp.eval(PREPARE)
      if (prepared?.ok !== true) throw new Error(`prepare failed: ${JSON.stringify(prepared)}`)
    }
    const quiet = await waitForQuiet(cdp, ROOT_SELECTOR)
    // A cap that ends in "here is a snapshot anyway" is a guess presented as a reading: the state was never
    // observed to settle, so nothing below would mean what the files say it means.
    if (quiet.timedOut) {
      await stop()
      console.error(`render-snapshot: the root never settled within ${quiet.samples} samples (${quiet.signature}); nothing was written`)
      process.exit(2)
    }
    const meta = { target: TARGET, root: ROOT_SELECTOR, viewport: VIEWPORT, quiet, electronPid: child.pid }

    const readings = ALL ? ['a1', 'a2', 'b', 'c', 'd'] : ['a1']
    const results = {}
    /** Captured right after a control's undo: must match a1, or the control leaked into the next reading. */
    const rechecks = {}
    for (const reading of readings) {
      if (reading === 'b') {
        const applied = await cdp.eval(CONTROL_SCRIPTS.padding(CONTROL_SELECTOR))
        if (applied?.ok !== true) throw new Error(`control padding failed: ${JSON.stringify(applied)}`)
        meta.control = { kind: 'padding', selector: CONTROL_SELECTOR, ...applied }
        await sleep(200)
      }
      if (reading === 'c') {
        const applied = await cdp.eval(CONTROL_SCRIPTS.wrap(CONTROL_SELECTOR))
        if (applied?.ok !== true) throw new Error(`control wrap failed: ${JSON.stringify(applied)}`)
        meta.control = { kind: 'wrap', selector: CONTROL_SELECTOR, ...applied }
        await sleep(200)
      }
      if (reading === 'd') {
        const applied = await cdp.eval(CONTROL_SCRIPTS.noise())
        if (applied?.ok !== true) throw new Error(`control noise failed: ${JSON.stringify(applied)}`)
        meta.control = { kind: 'noise', ...applied }
      }
      if (reading === 'a2') await waitForQuiet(cdp, ROOT_SELECTOR)

      const snapshot = await capture(cdp, ROOT_SELECTOR)
      if (snapshot.error !== undefined) {
        await stop()
        console.error(`render-snapshot: ${snapshot.error} (${ROOT_SELECTOR}); nothing was written`)
        process.exit(2)
      }
      if (snapshot.counts.nodes <= 2) {
        await stop()
        console.error(`render-snapshot: root ${ROOT_SELECTOR} has no nodes (nodes=${snapshot.counts.nodes}); nothing was written`)
        process.exit(3)
      }
      const dir = path.join(OUT, reading)
      write(dir, snapshot, { ...meta, reading })
      results[reading] = { nodes: snapshot.counts.nodes, styled: snapshot.counts.styled, dir }

      // Undo, then read once more: the assertion is that the page came back to the state A was taken in.
      if (reading === 'b' || reading === 'c') {
        await cdp.eval(reading === 'b' ? UNDO.padding(CONTROL_SELECTOR) : UNDO.wrap())
        const back = await waitForQuiet(cdp, ROOT_SELECTOR)
        const recheck = await capture(cdp, ROOT_SELECTOR)
        if (recheck.error === undefined) {
          rechecks[reading] = {
            html: recheck.html,
            computed: JSON.stringify(recheck.computed, null, 2) + String.fromCharCode(10),
            settled: back.timedOut !== true
          }
        }
      }
      if (reading !== 'a1') await sleep(250)
    }

    const verdicts = []
    if (ALL) {
      const a1 = readDir(path.join(OUT, 'a1'))
      const a2 = readDir(path.join(OUT, 'a2'))
      const b = readDir(path.join(OUT, 'b'))
      const c = readDir(path.join(OUT, 'c'))
      const d = readDir(path.join(OUT, 'd'))
      const sameA = a1.html === a2.html && a1.computed === a2.computed
      const bHtml = firstDiff(a1.html, b.html)
      const bComputed = firstDiff(a1.computed, b.computed)
      const cHtml = firstDiff(a1.html, c.html)
      const cComputed = firstDiff(a1.computed, c.computed)
      const dHtml = firstDiff(a1.html, d.html)
      const dComputed = firstDiff(a1.computed, d.computed)
      verdicts.push({ id: 'A  same state twice', ok: sameA, detail: sameA ? 'both files byte-identical' : `html ${firstDiff(a1.html, a2.html) ? 'differs at line ' + firstDiff(a1.html, a2.html).line : 'same'} · computed ${firstDiff(a1.computed, a2.computed) ? 'differs at line ' + firstDiff(a1.computed, a2.computed).line : 'same'}` })
      verdicts.push({ id: 'B  padding +1px', ok: bComputed !== null, detail: bComputed ? `computed.json line ${bComputed.line}: ${JSON.stringify(bComputed.left)} -> ${JSON.stringify(bComputed.right)}${bHtml ? ' (html also line ' + bHtml.line + ')' : ' (html unchanged)'}` : 'computed.json did not change' })
      verdicts.push({ id: 'B  undo restores', ok: rechecks.b !== undefined && rechecks.b.html === a1.html && rechecks.b.computed === a1.computed, detail: rechecks.b === undefined ? 'no recheck was taken' : rechecks.b.html === a1.html && rechecks.b.computed === a1.computed ? 'identical to a1' : `html ${firstDiff(a1.html, rechecks.b.html) ? 'line ' + firstDiff(a1.html, rechecks.b.html).line : 'same'} · computed ${firstDiff(a1.computed, rechecks.b.computed) ? 'line ' + firstDiff(a1.computed, rechecks.b.computed).line : 'same'}` })
      verdicts.push({ id: 'C  wrapper div', ok: cHtml !== null, detail: cHtml ? `snapshot.html line ${cHtml.line}: ${JSON.stringify(cHtml.left)} -> ${JSON.stringify(cHtml.right)}${cComputed ? ' · computed also line ' + cComputed.line : ''}` : 'snapshot.html did not change' })
      verdicts.push({ id: 'C  undo restores', ok: rechecks.c !== undefined && rechecks.c.html === a1.html && rechecks.c.computed === a1.computed, detail: rechecks.c === undefined ? 'no recheck was taken' : rechecks.c.html === a1.html && rechecks.c.computed === a1.computed ? 'identical to a1' : `html ${firstDiff(a1.html, rechecks.c.html) ? 'line ' + firstDiff(a1.html, rechecks.c.html).line : 'same'} · computed ${firstDiff(a1.computed, rechecks.c.computed) ? 'line ' + firstDiff(a1.computed, rechecks.c.computed).line : 'same'}` })
      verdicts.push({ id: 'D  wait 3s + hover', ok: dHtml === null && dComputed === null, detail: dHtml === null && dComputed === null ? 'neither file changed' : `html ${dHtml ? 'line ' + dHtml.line : 'same'} · computed ${dComputed ? 'line ' + dComputed.line : 'same'}` })
    }

    console.log(path.relative(REPO, OUT).replaceAll(path.sep, '/'))
    console.log(`target=${TARGET} root=${ROOT_SELECTOR} viewport=${VIEWPORT.width}x${VIEWPORT.height}`)
    console.log(`quiet=${quiet.signature} samples=${quiet.samples}${quiet.timedOut ? ' (TIMED OUT: the root never settled)' : ''}`)
    for (const reading of readings) {
      console.log(`${reading}: nodes=${results[reading].nodes} styled=${results[reading].styled}`)
    }
    for (const verdict of verdicts) {
      console.log(`${verdict.ok ? 'PASS' : 'FAIL'}  ${verdict.id}  ${verdict.detail}`)
    }
    socket.close()
    await stop()
    if (verdicts.some((verdict) => !verdict.ok)) process.exit(1)
  } catch (error) {
    await stop()
    console.error(`render-snapshot: ${error.message}`)
    if (log.trim() !== '') console.error(log.trim().split(/\r?\n/).slice(-6).join('\n'))
    process.exit(2)
  }
}

main().catch((error) => {
  console.error(`render-snapshot: ${error.message}`)
  process.exit(2)
})
