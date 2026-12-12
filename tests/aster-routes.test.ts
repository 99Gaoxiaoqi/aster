/**
 * Every `aster://` route still opens.
 *
 * This is deliberately weaker than #102's byte-for-byte comparison and deliberately stronger than the
 * suite was: the comparison proved the move changed nothing, and this one keeps the pages openable
 * after the *next* move. It was written because the first version of #102 sent `aster://newtab` to a
 * 500 - `join(__dirname, '../renderer')` had been copied into a file one directory deeper - and every
 * test in the repo stayed green.
 *
 * What it does not check: what a page looks like. That is the page modules' own tests.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createAsterHandler } from '../src/main/protocol/aster-router.js'

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => c)

/** A renderer root with the one file the new-tab page reads, so the route can answer. */
const rendererRoot = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-routes-'))
  writeFileSync(
    path.join(dir, 'newtab.html'),
    '<!doctype html><html><body><script id="newtab-data">{}</script></body></html>',
    'utf8'
  )
  return dir
}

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
  rendererRoot: rendererRoot(),
  pageLanguage: () => 'zh-CN' as const,
  pageFontScale: () => 1,
  pageTokens: (scale: number) => `--font-scale: ${scale};`,
  activeProfileId: () => 'default',
  storesFor: () => ({ bookmarks: { list: () => [], query: () => [], remove: () => true } }),
  mutateBookmarks: () => true,
  broadcast: () => undefined,
  historyPage: () => '<history/>',
  translatePage: async () => '<translate/>',
  recallPage: async () => '<recall/>',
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

const URLs = [
  'aster://selection-card/card/1',
  'aster://quick-look/close',
  'aster://error?url=https%3A%2F%2Fx.example&code=404',
  'aster://history',
  'aster://bookmarks',
  'aster://reader?id=1',
  'aster://translate?text=hi',
  'aster://recall?q=ex',
  'aster://activity',
  'aster://downloads',
  'aster://newtab',
  'aster://newtab/assets/index.js'
]

test('every aster:// route answers, and none of them answers 5xx', async () => {
  const handler = createAsterHandler(deps as never)
  for (const raw of URLs) {
    const response = await handler(new Request(raw))
    const body = await response.text()
    assert.ok(response.status < 500, `${raw} answered ${response.status}`)
    assert.ok(body.length > 0, `${raw} answered an empty body`)
  }
})

test('an unknown internal address still answers, with the 404 page', async () => {
  const handler = createAsterHandler(deps as never)
  const response = await handler(new Request('aster://nothing-here'))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '<unknown/>')
})
