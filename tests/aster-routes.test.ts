/**
 * Every `aster://` route still opens - and opens as itself.
 *
 * This is deliberately weaker than #102's byte-for-byte comparison and deliberately stronger than the
 * suite was: the comparison proved the move changed nothing, and this one keeps the pages openable
 * after the *next* move. It was written because the first version of #102 sent `aster://newtab` to a
 * 500 - `join(__dirname, '../renderer')` had been copied into a file one directory deeper - and every
 * test in the repo stayed green.
 *
 * #116: the three page routes used stubs (`historyPage: () => '<history/>'`), so "answers, not 5xx"
 * proved nothing about the page code. They now render through the real modules, and each row carries a
 * marker the page itself emits. Without the marker a deleted route row still answers 200 - with the
 * unknown-address page - and a name-only check stays green. The marker is what makes deleting a row red.
 *
 * What it does not check: what a page looks like. That is the page modules' own tests.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'

import { createAsterHandler } from '../src/main/protocol/aster-router.js'

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => c)

/**
 * A renderer root with the one file the new-tab page reads, so the route can answer.
 *
 * Built in `before` and removed in `after`, not at module load. The first version called `mkdtempSync`
 * inside the `deps` literal, which runs once when the file is imported and never cleaned up: every suite
 * run left one `aster-routes-*` directory behind, and importing the file without running it created one
 * for nothing. A test that creates a directory owns removing it, and "owns" has to mean the lifetime of
 * the tests rather than the lifetime of the process.
 */
let rendererRootDir = ''

before(() => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-routes-'))
  writeFileSync(
    path.join(dir, 'newtab.html'),
    '<!doctype html><html><body><script id="newtab-data">{}</script></body></html>',
    'utf8'
  )
  rendererRootDir = dir
})

after(() => {
  if (rendererRootDir !== '') rmSync(rendererRootDir, { recursive: true, force: true })
})

const deps = {
  selectionCards: () => ({ page: () => new Response('<card/>', { headers: { 'content-type': 'text/html' } }) }),
  settings: () => ({
    getAppearance: () => ({ fontScale: 1 }),
    getSkillsSettings: () => ({ skillsMarketUrl: '', hiddenSelectionSites: [] }),
    getBehaviour: () => ({ openLinksInQuickLook: true }),
    getProxy: () => null,
    hideSelectionSite: () => undefined,
    publicPath: () => ({})
  }),
  activity: () => ({ list: () => [], clear: () => undefined, restore: () => 0 }),
  downloads: () => ({ list: () => [], get: () => undefined, update: () => undefined }),
  mediaManager: () => ({ allItems: () => [], downloadItem: async () => undefined }),
  favicons: () => ({ urlFor: () => null }),
  windows: () => ({ all: () => [], regular: () => [] }),
  // A getter: the handler reads it per request, so it must see the directory `before` created rather than
  // the empty string that stood here when the module was imported.
  get rendererRoot(): string {
    return rendererRootDir
  },
  pageLanguage: () => 'zh-CN' as const,
  pageFontScale: () => 1,
  pageTokens: (scale: number) => `--font-scale: ${scale};`,
  activeProfileId: () => 'default',
  storesFor: () => ({
    bookmarks: { list: () => [], query: () => [], remove: () => true },
    history: { delete: () => true, list: () => [], clear: () => undefined }
  }),
  mutateBookmarks: () => true,
  broadcast: () => undefined,
  historyListRows: () => ({ rows: [], total: 0, problems: [] }),
  translateProvider: () => null,
  translateModels: () => [],
  requestTranslation: async () => ({ error: 'no provider' }),
  recallProvider: () => null,
  historySuggest: () => [],
  widenRecallTerms: async () => [],
  newtabBlob: () => ({ closed: [], frequent: [], language: 'zh-CN', fontScale: 1 }),
  serveBuiltFile: () => new Response('built', { headers: { 'content-type': 'text/javascript' } }),
  escapeHtml,
  unknownInternalPage: () => '<unknown/>',
  activityData: {
    entries: () => [],
    overview: () => undefined,
    threads: () => undefined,
    notes: () => undefined,
    observer: () => undefined,
    siteJobs: () => []
  },
  activityCommands: {
    clear: () => ({ kind: 'cleared', count: 0 }),
    retry: () => ({ kind: 'retried' }),
    flush: () => ({ kind: 'flushed' }),
    openSettings: () => ({ kind: 'settingsOpened' }),
    exclude: (site: string) => ({ kind: 'excluded', site })
  },
  downloadsData: { rows: () => [], media: () => [] },
  downloadsCommands: {
    forget: () => ({ kind: 'gone' }),
    clear: () => ({ kind: 'cleared', count: 0 }),
    reveal: async () => ({ kind: 'missing' }),
    open: async () => ({ kind: 'missing' }),
    cancel: () => ({ kind: 'ended' }),
    startMedia: async () => ({ kind: 'mediaStarted' })
  }
}

/**
 * Each row is the address plus a marker the page itself emits. The marker is the difference between
 * "this route answered" and "this route answered with its own page".
 */
const URLs: Array<[string, RegExp]> = [
  ['aster://selection-card/card/1', /^<card\/>$/],
  ['aster://quick-look/close', /^<html|^<!doctype/i],
  ['aster://error?url=https%3A%2F%2Fx.example&code=404', /<title>/],
  ['aster://history', /form action="aster:\/\/history" class="search"/],
  ['aster://bookmarks', /<title>/],
  ['aster://reader?id=1', /<title>|<style>/],
  ['aster://translate?text=hi', /class="retry"/],
  ['aster://recall?q=ex', /<footer>/],
  ['aster://activity', /<title>/],
  ['aster://downloads', /<title>/],
  ['aster://newtab', /newtab-data/],
  ['aster://newtab/assets/index.js', /built/]
]

test('every aster:// route answers as itself, and none of them answers 5xx', async () => {
  const handler = createAsterHandler(deps as never)
  for (const [raw, marker] of URLs) {
    const response = await handler(new Request(raw))
    const body = await response.text()
    assert.ok(response.status < 500, `${raw} answered ${response.status}`)
    assert.ok(body.length > 0, `${raw} answered an empty body`)
    assert.match(body, marker, `${raw} answered something that is not its own page (the route may be gone)`)
  }
})

test('an unknown internal address still answers, with the 404 page', async () => {
  const handler = createAsterHandler(deps as never)
  const response = await handler(new Request('aster://nothing-here'))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '<unknown/>')
})
