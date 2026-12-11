/**
 * @kind behavior
 *
 * The first download on a fresh profile used to spend its whole tool call installing yt-dlp, ffmpeg and
 * ffprobe before asking whether the page had anything to download. These tests hold the two cheap facts
 * that can be known first - the media list already captured for the tab, and whether a direct link answers -
 * and pin the rule that uncertainty keeps the old path.
 *
 * The fake tools deliberately take longer than a second to install. A test that returns quickly therefore
 * proves the installer was not entered, rather than merely proving the fake was fast.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { MediaManager, type MediaManagerHost, type PageDownloadOutcome } from '../src/main/media-manager.js'
import type { MediaTools } from '../src/main/media-tools.js'
import type { MediaProbe } from '../src/main/media-manager.js'

const PAGE_URL = 'http://127.0.0.1:8799/plain'

class FakeTools {
  ensureCalls = 0

  ensure(): Promise<void> {
    this.ensureCalls += 1
    return new Promise((resolve) => setTimeout(resolve, 1_200))
  }

  onChanged(): () => void {
    return () => undefined
  }

  state(): unknown {
    return { ready: false, installing: null, versions: {} }
  }

  path(tool: string): string {
    return `C:/fake/${tool}.exe`
  }

  get binDir(): string {
    return 'C:/fake'
  }
}

class FakeSession {
  status = 404
  contentType: string | null = null
  readonly fetches: Array<{ url: string; method: string | undefined }> = []

  async fetch(url: string, init?: { method?: string }): Promise<Response> {
    this.fetches.push({ url, method: init?.method })
    const headers = this.contentType === null ? undefined : { 'content-type': this.contentType }
    return new Response(null, { status: this.status, headers })
  }
}

class FakeContents {
  scriptResult: 'none' | 'unknown' = 'none'
  scriptCalls = 0
  readonly session = new FakeSession()

  constructor(private readonly url: string) {}

  getURL(): string {
    return this.url
  }

  getTitle(): string {
    return 'Plain page'
  }

  async executeJavaScript(): Promise<string> {
    this.scriptCalls += 1
    return this.scriptResult
  }

  on(): void {}

  once(): void {}
}

const makeManager = (
  contents: FakeContents,
  tools: FakeTools,
  started: string[] = []
): { manager: MediaManager; headers: Array<{ url: string; referer: string }> } => {
  const headers: Array<{ url: string; referer: string }> = []
  const host = {
    downloads: {},
    downloadsFolder: () => 'D:/tmp',
    tools,
    grants: { covers: () => true },
    confirm: async () => ({ allowed: true }),
    addRequestHeaders: (_session: unknown, url: string, values: Record<string, string>) => {
      headers.push({ url, referer: values.Referer ?? '' })
    },
    startFileDownload: () => {
      const id = `row-${started.length + 1}`
      started.push(id)
      return id
    },
    notify: () => undefined,
    execPath: 'C:/electron.exe'
  } as unknown as MediaManagerHost
  const manager = new MediaManager(host)
  manager.watchTab(1, contents as never, 'Plain page')
  return { manager, headers }
}

const raceOutcome = async (
  manager: MediaManager,
  url: string,
  timeoutMs = 800
): Promise<PageDownloadOutcome | 'timeout'> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      manager.downloadPage(1, url),
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs)
      })
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

const defaultProbe: MediaProbe = {
  title: 'Plain page',
  analyzed: true,
  choices: [{ id: 'best', ext: 'mp4' }]
}

test('a loaded page with no media element answers without entering the tool installer', async () => {
  const contents = new FakeContents(PAGE_URL)
  contents.scriptResult = 'none'
  const tools = new FakeTools()
  const { manager } = makeManager(contents, tools)

  const started = Date.now()
  const outcome = await raceOutcome(manager, PAGE_URL)

  assert.notEqual(outcome, 'timeout')
  assert.equal((outcome as PageDownloadOutcome).kind, 'none')
  assert.match((outcome as { message: string }).message, /no downloadable media/i)
  assert.equal(tools.ensureCalls, 0, 'the empty verdict must be reached before ensure()')
  assert.ok(Date.now() - started < 1_000, 'the empty answer is on the sub-second path')
})

test('the exact 51.7 s request shape - an explicit /none.mp4 - answers from a 404', async () => {
  const contents = new FakeContents(PAGE_URL)
  const tools = new FakeTools()
  const { manager } = makeManager(contents, tools)
  contents.session.status = 404

  const started = Date.now()
  const outcome = await raceOutcome(manager, 'http://127.0.0.1:8799/none.mp4')

  assert.equal((outcome as PageDownloadOutcome).kind, 'none')
  assert.equal(contents.session.fetches.length, 1, 'one HEAD, not a tool install')
  assert.equal(contents.session.fetches[0]?.method, 'HEAD')
  assert.equal(tools.ensureCalls, 0)
  assert.ok(Date.now() - started < 1_000)
})

test('a direct file that answers with media starts through Chromium, with no tool install', async () => {
  const contents = new FakeContents(PAGE_URL)
  const tools = new FakeTools()
  const startedRows: string[] = []
  const { manager, headers } = makeManager(contents, tools, startedRows)
  contents.session.status = 200
  contents.session.contentType = 'video/mp4'

  const outcome = await raceOutcome(manager, 'http://127.0.0.1:8799/clip.mp4')

  assert.deepEqual(outcome, { kind: 'started', id: 'row-1' })
  assert.deepEqual(startedRows, ['row-1'])
  assert.deepEqual(headers, [{ url: 'http://127.0.0.1:8799/clip.mp4', referer: PAGE_URL }])
  assert.equal(tools.ensureCalls, 0)
})

test('a page this check cannot inspect keeps the old yt-dlp path instead of being called empty', async () => {
  const contents = new FakeContents(PAGE_URL)
  contents.scriptResult = 'unknown'
  const tools = new FakeTools()
  const { manager } = makeManager(contents, tools)
  ;(manager as unknown as { probePage: () => Promise<MediaProbe> }).probePage = async () => defaultProbe
  ;(manager as unknown as { startStream: () => Promise<string> }).startStream = async () => 'row-known'

  const outcome = await raceOutcome(manager, PAGE_URL)

  assert.deepEqual(outcome, { kind: 'started', id: 'row-known' })
})

test('an unanalysable page with no captured item is the second, post-probe empty verdict', async () => {
  const contents = new FakeContents(PAGE_URL)
  contents.scriptResult = 'unknown'
  const tools = new FakeTools()
  const { manager } = makeManager(contents, tools)
  ;(manager as unknown as { probePage: () => Promise<MediaProbe> }).probePage = async () => ({
    ...defaultProbe,
    analyzed: false
  })

  const outcome = await raceOutcome(manager, PAGE_URL)

  assert.equal((outcome as PageDownloadOutcome).kind, 'none')
})

test('injection: withholding the empty verdict enters ensure() and misses the one-second promise', async () => {
  const contents = new FakeContents(PAGE_URL)
  contents.scriptResult = 'unknown'
  const tools = new FakeTools()
  const { manager } = makeManager(contents, tools)
  ;(manager as unknown as { probePage: () => Promise<MediaProbe> }).probePage = async () => {
    await tools.ensure()
    return defaultProbe
  }
  ;(manager as unknown as { startStream: () => Promise<string> }).startStream = async () => 'row-slow'

  const started = Date.now()
  const outcome = await manager.downloadPage(1, PAGE_URL)

  assert.deepEqual(outcome, { kind: 'started', id: 'row-slow' })
  assert.equal(tools.ensureCalls, 1)
  assert.ok(Date.now() - started >= 1_100, 'without the empty verdict the call waits on the installer')
})
