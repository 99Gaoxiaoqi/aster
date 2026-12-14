#!/usr/bin/env node
/**
 * Runtime baseline for the extension assembly layer.
 *
 *   node scripts/extensions-runtime-baseline.mjs --write
 *   node scripts/extensions-runtime-baseline.mjs
 *   node scripts/extensions-runtime-baseline.mjs --control mutate
 *
 * Why this is a separate instrument instead of a `node:test` case: the subject is
 * `ExtensionShims.invoke`, which only exists after Electron has created a session, loaded the
 * extension preload and put an extension in front of it. The 24-case `shims-baseline.test.ts` freezes
 * the pure functions underneath; this freezes the path an extension actually calls.
 *
 * The run uses a fresh ASTER_USER_DATA directory, writes the same bookmark and history rows every
 * time, and opens the fixture's options page as the extension context. Two readings are taken in the
 * same window; a field that differs between them is a defect in the baseline, not a reason to widen
 * the comparison. The first run is compared with the committed JSON file.
 *
 * `--control mutate` changes one returned value after the reading and asserts that the comparison
 * goes red. A snapshot that cannot fail is only a printout.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const FIXTURE = join(APP, 'tests', 'fixtures', 'extensions', 'runtime-baseline')
const SNAPSHOT = join(APP, 'tests', 'fixtures', 'extensions-runtime-baseline.json')
const FIXTURE_NAME = 'Aster extensions runtime baseline'

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}
const has = (name) => process.argv.includes(`--${name}`)
if (has('help') || has('h')) {
  console.log('Usage: node scripts/extensions-runtime-baseline.mjs [--write] [--control mutate] [--keep] [--port 9600]')
  console.log('  --write        replace tests/fixtures/extensions-runtime-baseline.json')
  console.log('  --control      mutate one returned value and require the comparison to fail')
  console.log('  --keep         leave the temporary profile and app log for inspection')
  console.log('  --port         devtools port (default 9600)')
  console.log('  --download-port local HTTP port for the successful download (default 9601)')
  process.exit(0)
}
const WRITE = has('write')
const CONTROL = arg('control', 'none')
const KEEP = has('keep')
const PORT = Number(arg('port', '9600'))
const DOWNLOAD_PORT = Number(arg('download-port', '9601'))
const OUT = arg('out', '')
const ELECTRON = join(APP, 'node_modules', 'electron', 'dist', 'electron.exe')
const USER_DATA = join(APP, '..', `aster-146-runtime-${process.pid}`)
const LOG = join(USER_DATA, 'app.log')

if (CONTROL !== 'none' && CONTROL !== 'mutate') {
  console.error('--control must be none or mutate')
  process.exit(2)
}
if (!existsSync(ELECTRON)) {
  console.error(`electron not found at ${ELECTRON} - run npm ci in this checkout first`)
  process.exit(2)
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

const bookmarks = [
  { url: 'https://a.test/', title: 'A', addedAt: 20 },
  { url: 'https://b.test/', title: 'B', addedAt: 10 },
  { url: 'https://c.test/', title: 'C', addedAt: 30 }
]
const visits = [
  { id: 'v1', title: 'Example', url: 'https://example.com/', visitedAt: 1_000, kind: 'visit', owner: 'user' },
  { id: 'v2', title: 'Example', url: 'https://example.com/', visitedAt: 2_000, kind: 'visit', owner: 'user' },
  { id: 'v3', title: 'Docs', url: 'https://docs.test/a', visitedAt: 3_000, kind: 'visit', owner: 'agent' }
]

const seedProfile = () => {
  mkdirSync(USER_DATA, { recursive: true })
  writeFileSync(join(USER_DATA, 'bookmarks.json'), JSON.stringify(bookmarks, null, 2) + '\n', 'utf8')
  writeFileSync(join(USER_DATA, 'history.jsonl'), visits.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
}

class Cdp {
  constructor(socket, timeoutMs = 30_000) {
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
    return new Promise((resolveSend, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} did not answer within ${this.timeoutMs}ms`))
      }, this.timeoutMs)
      this.pending.set(id, { resolve: resolveSend, reject, timer })
    })
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    }
    return result.result.value
  }
}

const openSocket = async (url) => {
  const socket = new WebSocket(url)
  await new Promise((resolveOpen, reject) => {
    socket.addEventListener('open', resolveOpen, { once: true })
    socket.addEventListener('error', () => reject(new Error('CDP socket error')), { once: true })
  })
  return socket
}

const json = async (path) => (await fetch(`http://127.0.0.1:${PORT}${path}`)).json()

const waitForTarget = async (predicate, label, timeoutMs = 30_000) => {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const targets = await json('/json/list').catch(() => [])
    const found = targets.find(predicate)
    if (found !== undefined) return found
    await sleep(200)
  }
  throw new Error(`${label} did not appear`)
}

const waitForExpression = async (cdp, expression, label, timeoutMs = 30_000) => {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const value = await cdp.eval(expression).catch(() => undefined)
    if (value !== undefined && value !== null && value !== false) return value
    await sleep(200)
  }
  throw new Error(`${label} did not become true`)
}

const stopApp = async (child) => {
  if (child === undefined || child.exitCode !== null) return
  await new Promise((resolveStop) => {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true
    })
    killer.once('exit', resolveStop)
    killer.once('error', resolveStop)
  })
  await sleep(500)
}

const firstDifference = (left, right, path = '') => {
  if (isDeepStrictEqual(left, right)) return null
  if (typeof left !== typeof right) return `${path || '<root>'}: ${typeof left} != ${typeof right}`
  if (left === null || right === null || typeof left !== 'object') {
    return `${path || '<root>'}: ${JSON.stringify(left)} != ${JSON.stringify(right)}`
  }
  if (Array.isArray(left) !== Array.isArray(right)) return `${path || '<root>'}: array shape differs`
  if (Array.isArray(left)) {
    if (left.length !== right.length) return `${path || '<root>'}: length ${left.length} != ${right.length}`
    for (let index = 0; index < left.length; index += 1) {
      const found = firstDifference(left[index], right[index], `${path}[${index}]`)
      if (found !== null) return found
    }
    return null
  }
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  if (!isDeepStrictEqual(leftKeys, rightKeys)) {
    return `${path || '<root>'}: keys ${leftKeys.join(',')} != ${rightKeys.join(',')}`
  }
  for (const key of leftKeys) {
    const found = firstDifference(left[key], right[key], path === '' ? key : `${path}.${key}`)
    if (found !== null) return found
  }
  return null
}

const mutate = (reading) => {
  const copy = JSON.parse(JSON.stringify(reading))
  copy.families.bookmarks['bookmarks.getTree'].value[0].children[1].children[0].title += ' (control)'
  copy.families.history['history.search.text'].value[0].title += ' (control)'
  copy.families.tabs['tabs.query.all'].value[0].title += ' (control)'
  copy.families.downloads['downloads.search.all'].value = [{ control: true }]
  copy.families.management['management.getAll'].value[0].name += ' (control)'
  copy.families.identity['identity.profile'].value.email = 'control@example.test'
  copy.families.offscreen['offscreen.has.during'].value = false
  copy.families.debugger['debugger.getTargets'].value[0].title += ' (control)'
  return copy
}

const removeDownloadFile = (file) => {
  if (typeof file !== 'string' || file === '') return
  if (!/^aster-runtime-baseline( \(\d+\))?\.txt$/.test(basename(file))) return
  rmSync(file, { force: true })
  console.log(`removed download: ${file}`)
}

const main = async () => {
  seedProfile()
  rmSync(LOG, { force: true })
  writeFileSync(LOG, '')
  const body = Buffer.from('aster extension runtime baseline\n')
  const server = createServer((request, response) => {
    if (request.url !== '/aster-runtime-baseline.txt') {
      response.writeHead(404)
      response.end('not found')
      return
    }
    response.writeHead(200, {
      'Content-Type': 'text/plain',
      'Content-Length': body.length,
      'Content-Disposition': 'attachment; filename="aster-runtime-baseline.txt"'
    })
    response.end(body)
  })
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(DOWNLOAD_PORT, '127.0.0.1', resolveListen)
  })
  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: APP,
    env: {
      ...process.env,
      ASTER_USER_DATA: USER_DATA,
      ASTER_TEST_HOOKS: '1'
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const logStream = []
  child.stdout.on('data', (chunk) => logStream.push(chunk))
  child.stderr.on('data', (chunk) => logStream.push(chunk))
  const flushLog = () => {
    writeFileSync(LOG, Buffer.concat(logStream))
  }
  const onExit = () => flushLog()
  child.once('exit', onExit)

  try {
    const shellTarget = await waitForTarget(
      (target) => target.type === 'page' && target.url.includes('renderer/index.html'),
      'the renderer page',
      60_000
    )
    const shell = new Cdp(await openSocket(shellTarget.webSocketDebuggerUrl), 60_000)
    await shell.send('Runtime.enable')
    await waitForExpression(
      shell,
      `typeof window.aster?.extensions?.debugLoadFolder === 'function'`,
      'window.aster.extensions.debugLoadFolder'
    )

    const load = await shell.eval(`(() => {
      window.__asterRuntimeLoad = null
      window.aster.extensions.debugLoadFolder(${JSON.stringify(FIXTURE)})
        .then((value) => { window.__asterRuntimeLoad = { ok: true, value } })
        .catch((error) => { window.__asterRuntimeLoad = { ok: false, error: String(error?.message ?? error) } })
      return true
    })()`)
    if (load !== true) throw new Error('the fixture load did not start')

    let promptAnswered = false
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      const state = await shell.eval(`window.aster.extensions.state()`)
      if (state?.prompt?.id !== undefined && !promptAnswered) {
        await shell.eval(`window.aster.extensions.answerPrompt(${JSON.stringify(state.prompt.id)}, true)`)
        promptAnswered = true
      }
      const loaded = await shell.eval(`window.__asterRuntimeLoad`)
      if (loaded !== null && loaded !== undefined) {
        if (loaded.ok !== true) throw new Error(`loading the fixture failed: ${loaded.error}`)
        break
      }
      await sleep(200)
    }
    if (!promptAnswered) throw new Error('the extension install prompt never appeared')

    const state = await shell.eval(`window.aster.extensions.state()`)
    const fixture = state.list.find((entry) => entry.name === FIXTURE_NAME)
    if (fixture === undefined) throw new Error(`${FIXTURE_NAME} is not in the extension list after loading`)
    await shell.eval(`window.aster.extensions.openOptions(${JSON.stringify(fixture.id)})`)

    const extensionTarget = await waitForTarget(
      (target) => target.type === 'page' && target.url === `chrome-extension://${fixture.id}/runner.html`,
      'the fixture options page'
    )
    const extension = new Cdp(await openSocket(extensionTarget.webSocketDebuggerUrl), 120_000)
    await extension.send('Runtime.enable')
    await waitForExpression(
      extension,
      `globalThis.__asterRuntimeBaselineReady === true`,
      'the fixture runner script'
    )

    const options = { downloadUrl: `http://127.0.0.1:${DOWNLOAD_PORT}/aster-runtime-baseline.txt` }
    const first = await extension.eval(`globalThis.__asterRuntimeBaseline(${JSON.stringify(options)})`)
    const firstFile = await extension.eval(`globalThis.__asterRuntimeDownloadFile ?? null`)
    removeDownloadFile(firstFile)
    await extension.eval(`globalThis.__asterRuntimeDownloadFile = null`)
    const second = await extension.eval(`globalThis.__asterRuntimeBaseline(${JSON.stringify(options)})`)
    const secondFile = await extension.eval(`globalThis.__asterRuntimeDownloadFile ?? null`)
    removeDownloadFile(secondFile)
    if (!isDeepStrictEqual(first, second)) {
      throw new Error(`two readings in the same window differ: ${firstDifference(first, second)}`)
    }

    const actual = CONTROL === 'mutate' ? mutate(first) : first
    const body = JSON.stringify(actual, null, 2) + '\n'
    const digest = createHash('sha256').update(body).digest('hex')
    const caseCount = Object.values(actual.families).reduce(
      (total, family) => total + Object.keys(family).length,
      0
    )
    console.log(`families: ${Object.keys(actual.families).length} · cases: ${caseCount}`)
    console.log(`two runs identical: yes · sha256: ${digest}`)
    if (OUT !== '') {
      const outFile = resolve(OUT)
      mkdirSync(dirname(outFile), { recursive: true })
      writeFileSync(outFile, body, 'utf8')
      console.log(`actual: ${outFile}`)
    }

    if (WRITE) {
      writeFileSync(SNAPSHOT, body, 'utf8')
      console.log(`snapshot: ${SNAPSHOT}`)
      return
    }

    if (!existsSync(SNAPSHOT)) {
      throw new Error(`missing snapshot ${SNAPSHOT}; run with --write once, review it, then commit it`)
    }
    const expected = JSON.parse(readFileSync(SNAPSHOT, 'utf8'))
    if (CONTROL === 'mutate') {
      const families = Object.keys(expected.families)
      const differences = families.map((family) => [
        family,
        firstDifference(actual.families[family], expected.families[family])
      ])
      const unchanged = differences.filter(([, difference]) => difference === null).map(([family]) => family)
      for (const [family, difference] of differences) {
        if (difference !== null) console.log(`control failed as required: ${family}: ${difference}`)
      }
      if (unchanged.length > 0) {
        console.error(`control FAILED: these families still matched after mutation: ${unchanged.join(', ')}`)
        process.exitCode = 1
      }
      return
    }
    const different = firstDifference(actual, expected)
    if (different !== null) {
      console.error(`snapshot mismatch: ${different}`)
      process.exitCode = 1
      return
    }
    console.log('snapshot matches')
  } finally {
    flushLog()
    await stopApp(child)
    await new Promise((resolveClose) => server.close(resolveClose))
    if (!KEEP) {
      await sleep(500)
      rmSync(USER_DATA, { recursive: true, force: true })
    } else {
      console.log(`kept profile: ${USER_DATA}`)
    }
  }
}

main().catch((error) => {
  console.error(`extensions-runtime-baseline: ${error.message}`)
  process.exitCode = 2
})
