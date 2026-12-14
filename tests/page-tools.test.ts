/**
 * The page tools, run against a fake page instead of a live one.
 *
 * These seventeen methods lived on `BrowserManager` until #166, where no test could reach them: the
 * class imports `electron` and nothing in the suite builds one. The claims below are the ones the
 * port could break silently - the refusal that has to say why on the page, the busy flag that has to
 * stop a second run, and the run counter that has to make a batch in flight write nothing after the
 * person asked for the original back.
 *
 * What they are not: proof that the move changed no behaviour. That is the line-by-line comparison in
 * the commit. These are the ratchet that keeps the port from widening afterwards.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import type { PagePort, PageRecord } from '../src/main/page-tools.js'
import { PageTools } from '../src/main/page-tools.js'

const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())

interface FakeFrame {
  isDestroyed: () => boolean
  url: string
  frames: FakeFrame[]
  executeJavaScript: (script: string, world?: boolean) => Promise<unknown>
}

const makePage = (options: { collect?: unknown; onExecute?: (script: string) => void } = {}): {
  webContents: {
    isDestroyed: () => boolean
    getURL: () => string
    executeJavaScript: (script: string, world?: boolean) => Promise<unknown>
    capturePage: () => Promise<{ toDataURL: () => string; getSize: () => { width: number; height: number } }>
    stopFindInPage: (action: string) => void
    mainFrame: FakeFrame
  }
  calls: string[]
} => {
  const calls: string[] = []
  const run = async (script: string): Promise<unknown> => {
    calls.push(script)
    options.onExecute?.(script)
    if (script.includes('MAX_BLOCKS')) return options.collect ?? { lang: 'zh', sample: '这是一段中文', blocks: [] }
    return undefined
  }
  const frame: FakeFrame = {
    isDestroyed: () => false,
    url: 'https://example.test/page',
    frames: [],
    executeJavaScript: run
  }
  const webContents = {
    isDestroyed: () => false,
    getURL: () => 'https://example.test/page',
    executeJavaScript: run,
    capturePage: async () => ({
      toDataURL: () => 'data:image/png;base64,AA',
      getSize: () => ({ width: 640, height: 480 })
    }),
    stopFindInPage: (action: string) => {
      calls.push(`stopFindInPage:${action}`)
    },
    mainFrame: frame
  }
  return { webContents, calls }
}

const makeTools = (
  page: ReturnType<typeof makePage>,
  over: Partial<PagePort> & { id?: number; private?: boolean } = {}
): { tools: PageTools; calls: string[] } => {
  const id = over.id ?? 1
  const record: PageRecord = {
    id,
    title: 'Example',
    url: 'https://example.test/page',
    private: over.private ?? false,
    webContents: page.webContents as unknown as PageRecord['webContents']
  }
  const port: PagePort = {
    record: over.record ?? ((wanted?: number) => (wanted === id || wanted === undefined ? record : undefined)),
    accessibleToAgent: over.accessibleToAgent ?? (() => true),
    createTab: over.createTab ?? (() => ({}) as never)
  }
  return { tools: new PageTools(port), calls: page.calls }
}

const translateHost = (over: Partial<Record<string, unknown>> = {}) => {
  const calls: string[][] = []
  const host = {
    ready: () => true,
    target: () => '英文' as const,
    translate: async (texts: readonly string[]) => {
      calls.push([...texts])
      return texts.map(() => 'Hello')
    },
    sites: () => ({ auto: [] as string[], never: [] as string[] }),
    setSites: (patch: { auto?: readonly string[]; never?: readonly string[] }) => ({
      auto: [...(patch.auto ?? [])],
      never: [...(patch.never ?? [])]
    }),
    language: () => 'en' as const,
    ...over
  }
  return { host: host as never, calls }
}

const oneBlock = { lang: 'zh', sample: '这是一段中文', blocks: [{ root: [0], items: [{ k: 't', v: '你好', p: [0] }] }] }

test('translatePage refuses when the host is not ready, and says so on the page', async () => {
  const page = makePage({ collect: oneBlock })
  const { tools, calls } = makeTools(page)
  const { host } = translateHost({ ready: () => false })
  tools.setTranslateHost(host)

  assert.equal(await tools.translatePage(1), false)
  const overlay = calls.find((script) => script.includes('Set a model under Settings'))
  assert.ok(overlay !== undefined, 'the page never got the sentence that explains the refusal')
  assert.match(overlay ?? '', /4000/, 'the refusal is a final state and has to disappear on its own')
  assert.equal(calls.filter((script) => script.includes('MAX_BLOCKS')).length, 0, 'the page was read before the host was asked')
})

test('a second translatePage on one tab does not start a second run', async () => {
  const page = makePage({ collect: oneBlock })
  const { tools } = makeTools(page)
  let release: (() => void) | null = null
  let asked = 0
  const waitForRelease = async (): Promise<void> => {
    while (release === null) await new Promise((done) => setTimeout(done, 1))
  }
  const go = (): void => {
    if (release === null) throw new Error('the run never reached the model')
    release()
  }
  const host = {
    ready: () => true,
    target: () => '英文' as const,
    translate: async (texts: readonly string[]) => {
      asked += 1
      await new Promise<void>((done) => {
        release = done
      })
      return texts.map(() => 'Hello')
    },
    sites: () => ({ auto: [], never: [] }),
    setSites: (patch: { auto?: readonly string[]; never?: readonly string[] }) => ({
      auto: [...(patch.auto ?? [])],
      never: [...(patch.never ?? [])]
    }),
    language: () => 'en' as const
  }
  tools.setTranslateHost(host as never)

  const first = tools.translatePage(1)
  await waitForRelease()
  assert.equal(await tools.translatePage(1), true, 'the second call answers true: the page is being translated')
  assert.equal(asked, 1, 'the model was asked twice for one page')
  go()
  await first
})

test('showOriginal bumps the run, so a batch still in flight writes nothing', async () => {
  const page = makePage({ collect: oneBlock })
  const { tools, calls } = makeTools(page)
  let release: (() => void) | null = null
  const host = {
    ready: () => true,
    target: () => '英文' as const,
    translate: async (texts: readonly string[]) => {
      await new Promise<void>((done) => {
        release = done
      })
      return texts.map(() => 'Hello')
    },
    sites: () => ({ auto: [], never: [] }),
    setSites: (patch: { auto?: readonly string[]; never?: readonly string[] }) => ({
      auto: [...(patch.auto ?? [])],
      never: [...(patch.never ?? [])]
    }),
    language: () => 'en' as const
  }
  tools.setTranslateHost(host as never)

  const run = tools.translatePage(1)
  while (release === null) await new Promise((done) => setTimeout(done, 1))
  const before = calls.filter((script) => script.includes('__asterTranslateOriginals') && script.includes('entries =')).length
  await tools.showOriginal(1)
  if (release === null) throw new Error('the run never reached the model')
  ;(release as () => void)()
  await run
  const after = calls.filter((script) => script.includes('__asterTranslateOriginals') && script.includes('entries =')).length
  assert.equal(after, before, 'a batch that lost its run wrote into the page anyway')
})

test('toggleSiteTranslation moves the site between the two lists, and puts the page back when turning off', async () => {
  const page = makePage({ collect: oneBlock })
  const { tools, calls } = makeTools(page)
  const lists: Array<{ auto: string[]; never: string[] }> = []
  const host = {
    ready: () => true,
    target: () => '英文' as const,
    translate: async (texts: readonly string[]) => texts.map(() => 'Hello'),
    sites: () => ({ auto: ['example.test'], never: [] as string[] }),
    setSites: (patch: { auto?: readonly string[]; never?: readonly string[] }) => {
      const next = { auto: [...(patch.auto ?? [])], never: [...(patch.never ?? [])] }
      lists.push(next)
      return next
    },
    language: () => 'en' as const
  }
  tools.setTranslateHost(host as never)

  assert.equal(await tools.toggleSiteTranslation(1), true)
  assert.deepEqual(lists[0], { auto: [], never: ['example.test'] }, 'the site did not move from auto to never')
  assert.ok(
    calls.some((script) => script.includes('__asterTranslateOriginals')),
    'leaving a blocked site left the page translated'
  )
})

test('maybeAutoTranslate refuses a private tab', async () => {
  const page = makePage({ collect: oneBlock })
  const { tools, calls } = makeTools(page, { private: true })
  // The site is on the auto list, so the private check is the only thing between this tab and the
  // model: with an empty list the run would stop on "not a translated site" and the test would pass
  // whether the guard was there or not (found by the #166 injection, which stayed green).
  const { host, calls: asked } = translateHost({ sites: () => ({ auto: ['example.test'], never: [] }) })
  tools.setTranslateHost(host)

  tools.maybeAutoTranslate(1)
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(asked.length, 0, 'a private page was sent to the model')
  assert.equal(calls.filter((script) => script.includes('MAX_BLOCKS')).length, 0, 'a private page was read')
})

test('with no active tab, activeWebContents answers null and nothing is asked of a webContents', () => {
  const page = makePage()
  const { tools, calls } = makeTools(page, { record: () => undefined })

  assert.equal(tools.activeWebContents(), null)
  tools.stopFindInPage('clearSelection')
  assert.deepEqual(calls, [], 'a find was sent to a page that is not there')
})

test('page-tools does not import the manager, and its port never mentions TabRecord', () => {
  const raw = fs.readFileSync(resolve(ROOT, 'src/main/page-tools.ts'), 'utf8')
  // Comments may name the type they are explaining; the code is what must not.
  const source = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.doesNotMatch(source, /from '\.\/browser-manager'/, 'the module imports the manager: the port is not a boundary')
  assert.doesNotMatch(source, /\bTabRecord\b/, 'the port names TabRecord, which is the type it exists to keep out')
})
