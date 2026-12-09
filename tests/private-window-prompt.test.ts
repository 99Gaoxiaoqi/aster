/**
 * @kind behavior
 *
 * A private page makes two promises that are kept in two different places, and both break when a prompt
 * names a private tab. (The product does not send one today: the agent panel is not mounted in a private
 * window - `App.tsx:125`, `:282` - so the private *window* half is a boundary. The private *tab* half,
 * in a regular window, is reachable: `command-palette.tsx:129` calls `tabs.createPrivate()`.)
 *
 * 1. Nothing about what was visited is kept. The prompt handler in main filled `request.site` from the
 *    tab's URL, and the agent wrote that into `chats/<id>.json` and fed it to site learning. The fix is
 *    `siteOfTab`: a private tab answers "record nothing", and the answer has to be `undefined` rather
 *    than `''` - an empty string is still a value passed along, even though `persistChat` would drop it.
 * 2. A tool handed that tab's id says why, not "There is no tab 7." That decision is made in
 *    `tool-tab-guard.ts` from `BrowserRouter.privateTab()`; `private-tab-guard.test.ts` and
 *    `browser-router.test.ts` hold the two halves, and the last test here pins the order that makes
 *    them meet (the private-window check must run before the byArg "no such tab" fallback).
 *
 * The source assertions at the end are a supplement, not the contract.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { siteOfTab } from '../src/main/prompt-site.js'

const regular = { private: false, url: '' }
const privateTab = { private: true, url: '' }

test('a private tab records no site at all', () => {
  assert.equal(siteOfTab({ private: true, url: 'https://example.com/secret/page' }), undefined)
  assert.equal(siteOfTab({ private: true, url: 'https://www.example.com/' }), undefined)
  // One record, one branch: a private window's manager sets `defaultPrivate`, so every tab it creates
  // carries `private` for the same reason a private tab in a regular window does.
})

test('a regular tab still records its hostname, minus www.', () => {
  assert.equal(siteOfTab({ private: false, url: 'https://www.Example.com/a?b=c' }), 'example.com')
  assert.equal(siteOfTab({ private: false, url: 'https://docs.test:8443/x' }), 'docs.test')
})

test('a tab main cannot identify, or a page with no host, records nothing', () => {
  assert.equal(siteOfTab(undefined), undefined)
  assert.equal(siteOfTab({ private: false, url: 'about:blank' }), undefined)
  assert.equal(siteOfTab({ private: false, url: '' }), undefined)
  assert.equal(siteOfTab({ private: false, url: 'not a url' }), undefined)
})

test('the prompt handler decides the site through siteOfTab, not from the URL alone', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'ASTER_REPO_ROOT is required for the wiring assertion')
  const main = readFileSync(path.join(root, 'src/main/index.ts'), 'utf8')
  const start = main.indexOf("ipcMain.handle('aster:agent:prompt'")
  assert.ok(start >= 0, 'the prompt handler was not found')
  const handler = main.slice(start, main.indexOf("ipcMain.handle('aster:agent:stop'", start))

  // The sender's own manager: `router.listTabs()` flattens regular windows only, so asking it would
  // answer "no such tab, not private" for exactly the tab this is about, and the leak would return
  // with every test still green. That is why the receiver is named here.
  assert.match(handler, /const manager = browserFor\(event\)/, 'the handler does not use the sending window')
  assert.match(handler, /manager\.listTabs\(\)\.find\(/, 'the handler never asks which tab it is about')
  // One record, one answer: the url must not be read separately from the private flag.
  assert.doesNotMatch(handler, /webContentsOf/, 'the handler reads the page from a second source')
  assert.match(handler, /siteOfTab\(tab\)/, 'the handler computes the site without the private check')
  assert.doesNotMatch(handler, /new URL\(url\)\.hostname/, 'the handler still turns a URL into a site on its own')
})

test('the private-window refusal runs before the byArg fallback', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'ASTER_REPO_ROOT is required for the wiring assertion')
  const guard = readFileSync(path.join(root, 'src/main/tool-tab-guard.ts'), 'utf8')
  const privateAt = guard.indexOf('browser.privateTab(requested)')
  const fallbackAt = guard.indexOf('return requested')
  assert.ok(privateAt >= 0, 'the guard never asks whether a missing id is a private window')
  assert.ok(fallbackAt >= 0, 'the byArg fallback was not found')
  assert.ok(
    privateAt < fallbackAt,
    'the private-window check must come first: after the fallback nothing refuses, and the tool answers "There is no tab N."'
  )
  assert.match(guard, /throw new PrivateTabRefusal\(\)/, 'the branch must reuse the private refusal, not a new sentence')
})
