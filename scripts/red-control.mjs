// Positive control for a CDP screenshot: put a 200x200 opaque red block on the TOP layer of a page,
// then ask whether the capture can see it.
//
// Usage: node scripts/red-control.mjs --port 9333 --target <id prefix> [--out red-control]
//        --help prints that line and exits; the app must be started with --remote-debugging-port=<port>.
//
// What this proves: the change landed in the document, AND the picture contains it. Those are two
// separate read-backs on purpose — the case is injected, `getComputedStyle` / `getBoundingClientRect` /
// `elementFromPoint` are printed before the shot, and only then are red pixels counted. Drop either
// half and this becomes an assertion that can only ever pass: "same sha as before" cannot tell
// "the capture cannot see it" from "the injection never happened", and three rounds of #135/#143 were
// spent on exactly that ambiguity.
//
// The block is appended to document.documentElement with position:fixed and the largest z-index, so a
// zero reading means the pixel channel, not a lower layer hidden behind an opaque child.
//
// A capture of one target never shows another target's content: a page view and the browser UI window
// are separate documents. Use --target to name which one, and print `target id` (below) with the sha.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const USAGE =
  'Usage: node scripts/red-control.mjs --port <devtools port> [--target <id prefix>] [--out red-control]'
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(USAGE)
  console.log('Prints, for one page target: whether the injected red block landed, then whether a capture contains it.')
  process.exit(0)
}

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}

// pngjs is resolved from THIS repository (the script lives in its scripts/), not from a hard-coded
// checkout: it has to run from a clone, a lane worktree and a packaged tree alike.
const requireFromRepo = createRequire(join(here, '..', 'package.json'))
let PNG
try {
  ;({ PNG } = requireFromRepo('pngjs'))
} catch {
  console.error('red-control needs the pngjs devDependency: run `npm ci` in this checkout first.')
  process.exit(3)
}
const PORT = Number(arg('port', '9333'))
const OUT = arg('out', 'red-control')
const OUTDIR = dirname(isAbsolute(OUT) ? OUT : resolve(OUT))
mkdirSync(OUTDIR, { recursive: true })

const WANT = arg('target', '')

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const pages = targets.filter((t) => t.type === 'page' && !t.url.startsWith('devtools://'))
const target = WANT === '' ? pages[0] : pages.find((t) => t.id.startsWith(WANT))
if (target === undefined) {
  console.error(
    `no matching page target on port ${PORT}:`,
    JSON.stringify(pages.map((t) => [t.id, t.url]), null, 1)
  )
  process.exit(2)
}
console.log('target id:', target.id, '· url:', target.url)

const ws = new WebSocket(target.webSocketDebuggerUrl)
let seq = 0
const waiting = new Map()
const send = (method, params = {}) =>
  new Promise((resolveCall, reject) => {
    const id = ++seq
    waiting.set(id, resolveCall)
    ws.send(JSON.stringify({ id, method, params }))
    setTimeout(() => {
      if (waiting.delete(id)) reject(new Error(`${method} timed out`))
    }, 30_000)
  })
ws.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && waiting.has(message.id)) {
    waiting.get(message.id)(message.result)
    waiting.delete(message.id)
  }
}
await new Promise((resolveOpen) => {
  ws.onopen = resolveOpen
})

const shot = async (file) => {
  const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  const bytes = Buffer.from(result.data, 'base64')
  writeFileSync(file, bytes)
  return bytes
}

const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}

const before = await shot(`${OUT}-before.png`)
const shaBefore = createHash('sha256').update(before).digest('hex').slice(0, 16)

// The five lines, plus the read-backs that keep "it did not land" distinguishable from "the capture
// cannot see it".
const injected = await evaluate(`(() => {
  const d = document.createElement('div')
  d.id = 'aster-red-control'
  d.style.cssText = 'position:fixed;left:0;top:0;width:200px;height:200px;background:rgb(255,0,0);z-index:2147483647'
  document.documentElement.appendChild(d)
  const cs = getComputedStyle(d)
  const r = d.getBoundingClientRect()
  const top = document.elementFromPoint(50, 50)
  return {
    connected: d.isConnected,
    topAt_50_50: top === null ? null : { id: top.id, tag: top.tagName, isRedBlock: top === d },
    styleAttr: d.getAttribute('style'),
    computedBackground: cs.backgroundColor,
    computedZ: cs.zIndex,
    rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    dpr: devicePixelRatio,
    innerViewport: { w: innerWidth, h: innerHeight },
    docChildren: document.documentElement.children.length
  }
})()`)
console.log('injection read-back:', JSON.stringify(injected))

await new Promise((resolveWait) => setTimeout(resolveWait, 400))
const after = await shot(`${OUT}-after.png`)
const shaAfter = createHash('sha256').update(after).digest('hex').slice(0, 16)

const red = (file) => {
  const png = PNG.sync.read(Buffer.from(file))
  const hits = []
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const i = (png.width * y + x) << 2
      if (png.data[i] > 200 && png.data[i + 1] < 60 && png.data[i + 2] < 60) hits.push([x, y])
    }
  }
  if (hits.length === 0) return { count: 0, bbox: null, size: [png.width, png.height] }
  let minX = Infinity
  let minY = Infinity
  let maxX = -1
  let maxY = -1
  for (const [x, y] of hits) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return { count: hits.length, bbox: [minX, minY, maxX, maxY], size: [png.width, png.height] }
}

const beforeRed = red(before)
const afterRed = red(after)
const expected =
  Math.round(injected.rect.width * injected.dpr) * Math.round(injected.rect.height * injected.dpr)

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(' ')
console.log('png magic before :', hex(before.subarray(0, 4)), 'bytes', before.length)
console.log('png magic after  :', hex(after.subarray(0, 4)), 'bytes', after.length)
console.log('sha before/after:', shaBefore, shaAfter, shaBefore === shaAfter ? 'IDENTICAL' : 'DIFFERENT')
console.log('red pixels before:', JSON.stringify(beforeRed))
console.log('red pixels after :', JSON.stringify(afterRed))
console.log('expected area     :', expected, '= rect', JSON.stringify(injected.rect), '* dpr^2', injected.dpr * injected.dpr)
console.log('area matches       :', afterRed.count === expected ? 'yes' : `no (${afterRed.count} vs ${expected})`)

// Parameter sensitivity: an endpoint that honours the request must answer with FF D8 FF here.
const jpeg = Buffer.from((await send('Page.captureScreenshot', { format: 'jpeg', quality: 40 })).data, 'base64')
console.log(
  'jpeg param       :',
  'magic',
  hex(jpeg.subarray(0, 3)),
  'bytes',
  jpeg.length,
  'sha',
  createHash('sha256').update(jpeg).digest('hex').slice(0, 16)
)

ws.close()
