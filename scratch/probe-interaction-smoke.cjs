/**
 * Real-window smoke for the interaction trio, driven without a model.
 *
 * Electron main + a real renderer + the real NetworkLog, then the same Interaction calls the host makes
 * for observe / act / expect. This is the implementer's own evidence (design §5 C7/C11 + the smoke), not
 * an independent review: the point is that the page is a real one and the answers are the real ones.
 *
 * Run: electron scratch/probe-interaction-smoke.cjs
 */
const { app, BrowserWindow } = require('electron')
const http = require('node:http')
const path = require('node:path')

const BUILD = 'D:/tmp/i65/main/interaction'
const { Interaction } = require(path.join(BUILD, 'session.js'))
const { DialogLog } = require(path.join(BUILD, 'dialog-log.js'))
const { networkSourceOf } = require(path.join(BUILD, 'network-source.js'))
const { NetworkLog } = require('D:/tmp/i65/main/network-log.js')

const PORT = 8841

const page = `<!doctype html>
<html><head><meta charset="utf-8"><title>Interaction smoke</title></head>
<body>
  <h1>Search</h1>
  <form id="searchForm" action="/collect" method="post">
    <label for="q">Query</label>
    <input id="q" name="q" type="text">
    <button id="go" type="submit">Search</button>
  </form>
  <div id="results"></div>
  <a id="result1" href="/item" style="display:none">Found 3 results</a>
  <button id="plain" type="button">Plain button</button>
  <script>
    document.getElementById('searchForm').addEventListener('submit', (event) => {
      event.preventDefault()
      fetch('/api/search?q=' + encodeURIComponent(document.getElementById('q').value))
      setTimeout(() => {
        document.getElementById('results').textContent = 'Found 3 results'
        document.getElementById('result1').style.display = 'inline'
      }, 80)
    })
  </script>
</body></html>`

const posts = []
let apiHits = 0
const server = http.createServer((request, response) => {
  if (request.method === 'POST') {
    posts.push(request.url)
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('collected')
    return
  }
  if (request.url.startsWith('/api/search')) {
    apiHits += 1
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, q: request.url.split('q=')[1] ?? '' }))
    }, 60)
    return
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(page)
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const run = async () => {
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))
  const win = new BrowserWindow({ show: false, width: 1100, height: 800 })
  const contents = win.webContents
  const reading = { page: `http://127.0.0.1:${PORT}/` }
  await contents.loadURL(reading.page)
  await sleep(150)

  const log = new NetworkLog()
  const interaction = new Interaction()
  const dialogs = new DialogLog()
  log.watch(1, contents)
  await log.warm(1, contents)
  dialogs.watch(1, contents)

  const observed = await interaction.observe(1, contents)
  reading.observe = {
    generation: observed.generation,
    total: observed.total,
    firstLines: observed.lines.slice(0, 10),
    warnings: observed.warnings
  }

  // C7, the pre-injection direction. The selector is the one the design names, so the check is the
  // design's check, not one invented to pass: if a ref were written into the page, this finds it.
  reading.c7Before = await contents.executeJavaScript(
    "({ refCount: document.querySelectorAll('[data-aster-ref]').length, asterAttrs: [...document.querySelectorAll('*')].filter((element) => [...element.attributes].some((attribute) => attribute.name.startsWith('data-aster'))).length })"
  )

  const queryRef = observed.nodes.find((node) => node.id === 'q')
  const goRef = observed.nodes.find((node) => node.id === 'go')
  reading.refs = { query: queryRef && queryRef.ref, go: goRef && goRef.ref }

  const filled = await interaction.act(1, contents, { ref: queryRef.ref, action: 'fill', value: 'aster' }, (id) =>
    networkSourceOf({ networkList: (tabId, query) => log.list(tabId, contents, query) }, id)
  )
  reading.fill = { effect: filled.effect, delivery: filled.delivery, controlState: filled.controlState }

  const probeSource = networkSourceOf({ networkList: (tabId, query) => log.list(tabId, contents, query) }, 1)
  reading.beforeClickCursor = probeSource.cursor
  const clicked = await interaction.act(1, contents, { ref: goRef.ref, action: 'click' }, (id) =>
    networkSourceOf({ networkList: (tabId, query) => log.list(tabId, contents, query) }, id)
  )
  reading.click = {
    effect: clicked.effect,
    delivery: clicked.delivery,
    controlState: clicked.controlState,
    pendingRequests: clicked.pendingRequests,
    requestsAfter: clicked.requestsAfter
  }

  // `expect` waits on a control's own state. The page reveals a link when the search answers, so the
  // fair sequence is the one the design describes: act, let the page react, observe again, then expect.
  reading.afterClickImmediate = probeSource.entriesAfter(reading.beforeClickCursor).length
  await sleep(400)
  const after = await interaction.observe(1, contents)
  const resultRef = after.nodes.find((node) => node.name.includes('Found 3 results'))
  reading.afterClickLines = after.lines.slice(0, 10)
  reading.expect = resultRef
    ? await interaction.expect(1, contents, { ref: resultRef.ref, text: 'Found 3 results', timeoutMs: 3000 }, interaction['book'](1))
    : { met: false, note: 'no control carries the results text' }

  // C11: the risk probe says "approval required", and the click is deliberately not dispatched. The
  // server counts what it received, and list_requests says whether collection was live at the time -
  // "0 posts" only means something next to available:true.
  const before = log.list(1, contents, { limit: 200 })
  const goAgain = after.nodes.find((node) => node.id === 'go')
  const risk = await interaction.probe(1, contents, { ref: goAgain.ref, action: 'click' })
  reading.c11 = {
    probe: risk,
    postsBefore: posts.length,
    available: before.available,
    entriesBefore: before.entries.length,
    collectingSince: before.collectingSince,
    postsAfterNoDispatch: posts.length
  }

  reading.ring = log.list(1, contents, { limit: 200 }).entries.map((entry) => [entry.seq, entry.type, entry.method, entry.url, entry.status])
  reading.apiHits = apiHits
  reading.dialogs = await dialogs.report(1)
  reading.c7AfterObserveAndAct = await contents.executeJavaScript(
    "document.querySelectorAll('[data-aster-ref]').length"
  )

  console.log(JSON.stringify(reading, null, 2))
  server.close()
  win.destroy()
  app.quit()
}

app.whenReady().then(() =>
  run().catch((error) => {
    console.log(JSON.stringify({ failed: String(error && error.stack ? error.stack : error) }, null, 2))
    server.close()
    app.exit(1)
  })
)
