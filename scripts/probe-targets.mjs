// Which CDP page targets can be captured at all, and do they paint?
//
// Usage: node scripts/probe-targets.mjs [--port 9333]
//        (the app must be started with --remote-debugging-port=<port>)
//
// What this proves: for every page target, the target id / url and its document visibility, whether a
// requestAnimationFrame callback fires, and whether Page.captureScreenshot answers — in both PNG and
// JPEG. #143 needed this because a capture and an injection in two different targets produced three
// rounds of "the channel is dead": a page view and the browser UI window are separate documents, and a
// sha taken from one says nothing about the other. Print the id next to every reading.
import { createHash } from 'node:crypto'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/probe-targets.mjs [--port <devtools port>]')
  console.log('Per page target: id / url / visibility / rAF / whether PNG and JPEG captures answer.')
  process.exit(0)
}
const PORT = Number(arg('port', '9333'))

let targets
try {
  targets = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(
    (t) => t.type === 'page'
  )
} catch (error) {
  console.error(`cannot reach a devtools endpoint on port ${PORT}: ${error.message}`)
  process.exit(2)
}
if (targets.length === 0) {
  console.error(`no page target on port ${PORT}`)
  process.exit(2)
}

const open = (url) =>
  new Promise((resolveOpen, reject) => {
    const ws = new WebSocket(url)
    let seq = 0
    const waiting = new Map()
    const send = (method, params = {}, ms = 8000) =>
      new Promise((res, rej) => {
        const id = ++seq
        waiting.set(id, res)
        try {
          ws.send(JSON.stringify({ id, method, params }))
        } catch (error) {
          waiting.delete(id)
          rej(error)
          return
        }
        setTimeout(() => {
          if (waiting.delete(id)) rej(new Error(`${method} timed out after ${ms}ms`))
        }, ms)
      })
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (message.id && waiting.has(message.id)) {
        const settle = waiting.get(message.id)
        waiting.delete(message.id)
        settle(message)
      }
    }
    ws.onerror = reject
    ws.onopen = () => resolveOpen({ ws, send })
  })

const magic = (bytes, n) =>
  [...bytes.subarray(0, n)].map((b) => b.toString(16).padStart(2, '0')).join(' ')
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16)

for (const target of targets) {
  const label = `${target.id.slice(0, 8)} ${target.url || '(empty url)'}`
  let conn
  try {
    conn = await open(target.webSocketDebuggerUrl)
  } catch (error) {
    console.log(`${label}\n  connect: FAILED ${error.message}`)
    continue
  }
  const { ws, send } = conn
  let info = 'evaluate failed'
  try {
    const result = await send(
      'Runtime.evaluate',
      {
        expression: `(async () => {
          const hasRaf = typeof requestAnimationFrame === 'function'
          const rafFired = hasRaf
            ? await Promise.race([
                new Promise((r) => requestAnimationFrame(() => r(true))),
                new Promise((r) => setTimeout(() => r(false), 700))
              ])
            : 'no-raf'
          return {
            visibility: document.visibilityState,
            hidden: document.hidden,
            rafFired,
            innerWH: [innerWidth, innerHeight],
            dpr: devicePixelRatio,
            title: document.title
          }
        })()`,
        awaitPromise: true,
        returnByValue: true
      },
      4000
    )
    info = JSON.stringify(result.result?.result?.value ?? result.result)
  } catch (error) {
    info = `TIMEOUT ${error.message}`
  }
  console.log(`${label}\n  dom: ${info}`)

  // A hidden (offscreen) view may need a paint kick before the first capture answers; a timeout here
  // is a reading, not a crash — say so instead of throwing.
  const capture = async (label2, params, head) => {
    try {
      const shot = await send('Page.captureScreenshot', params, 6000)
      if (shot.error) throw new Error(`${shot.error.message ?? 'protocol error'}`)
      if (shot.result?.data === undefined) throw new Error('no data in result')
      const bytes = Buffer.from(shot.result.data, 'base64')
      console.log(`  ${label2}: OK magic ${magic(bytes, head)} bytes ${bytes.length} sha ${sha(bytes)}`)
    } catch (error) {
      console.log(`  ${label2}: ${error.message}`)
    }
  }

  await capture('png capture', { format: 'png' }, 4)
  await capture('jpeg capture', { format: 'jpeg', quality: 40 }, 3)
  ws.close()
}
