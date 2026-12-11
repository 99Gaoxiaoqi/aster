/**
 * @kind behavior
 *
 * A private page makes two promises that are kept in two different places, and both break when a prompt
 * names a private tab.
 *
 * Both are boundaries today, and the difference between them is only how they are reached. A private
 * window cannot start a run at all - the agent panel is not mounted there (`App.tsx:125`, `:282`) - so
 * it takes a renderer that builds the prompt itself. A private tab inside a regular window has a panel,
 * but nothing in the product creates one: the only private entry point is `aster:tabs:newPrivate`, and
 * that opens a window (`index.ts:4735` -> `openPrivateWindow()`), not a tab. Test reached both halves
 * through the bridge, which is the point - `activeTabId` is the renderer's number, not ours.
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
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { siteOfTab, withoutPrivateReferences, type TabReference } from '../src/main/prompt-site.js'

const regular = { private: false, url: '' }
const privateTab = { private: true, url: '' }

/**
 * Where the prompt handler may live: the composition root, or one family file under `src/main/ipc/`.
 * A reader that only knew `index.ts` would still pass after an extraction - by finding nothing.
 */
function mainHandlerSources(root: string): string {
  const sources = [readFileSync(path.join(root, 'src/main/index.ts'), 'utf8')]
  for (const name of readdirSync(path.join(root, 'src/main/ipc'))) {
    if (name.endsWith('.ts')) sources.push(readFileSync(path.join(root, 'src/main/ipc', name), 'utf8'))
  }
  return sources.join('\n')
}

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

test('a reference chip that names a private tab is dropped whole, not emptied', () => {
  const auto = { tabId: 2, title: 'local page /private-tab', url: 'http://localhost:8823/private-tab' }
  const publicChip = { tabId: 3, title: 'public', url: 'http://127.0.0.1:8823/' }
  const typed: TabReference = { title: 'typed', url: 'https://typed.example/' }
  const privateIds = new Set([2])

  // The panel seeds `auto` by itself when the composer opens on a page (agent-panel.tsx useEffect), so
  // "the person chose to quote it" was never true for this case: dropping it is the only answer that
  // keeps the promise. Emptied fields would still be a record that a page was there.
  assert.deepEqual(withoutPrivateReferences([auto], privateIds), undefined)
  assert.deepEqual(withoutPrivateReferences([auto, publicChip], privateIds), [publicChip])
  // No tabId means a url the person typed, not a page this window is showing: untouched.
  assert.deepEqual(withoutPrivateReferences([typed], privateIds), [typed])
  // Nothing to do returns the same array, so the handler can tell "unchanged" from "rewritten".
  const untouched = [publicChip]
  assert.equal(withoutPrivateReferences(untouched, privateIds), untouched)
  assert.equal(withoutPrivateReferences(undefined, privateIds), undefined)
  assert.deepEqual(withoutPrivateReferences([], privateIds), [])
})

test('the prompt handler decides the site through siteOfTab, not from the URL alone', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'ASTER_REPO_ROOT is required for the wiring assertion')
  const main = mainHandlerSources(root)
  const start = main.indexOf("ipcMain.handle('aster:agent:prompt'")
  assert.ok(start >= 0, 'the prompt handler was not found')
  const handler = main.slice(start, main.indexOf("ipcMain.handle('aster:agent:stop'", start))

  // The sender's own manager: `router.listTabs()` flattens regular windows only, so asking it would
  // answer "no such tab, not private" for exactly the tab this is about, and the leak would return
  // with every test still green. That is why the receiver is named here.
  // Comments are stripped first: this file's own prose names `router.listTabs()` to say "not this one",
  // so a byte-level assertion would fail on the explanation rather than on the code.
  const code = handler
    .split(String.fromCharCode(10))
    .filter((line) => !line.trim().startsWith('//'))
    .join(String.fromCharCode(10))

  assert.match(code, /const manager = (?:deps\.)?browserFor\(event\)/, 'the handler does not use the sending window')
  assert.match(code, /const tabs = manager\?\.listTabs\(\)/, 'the handler never asks which tab it is about')
  assert.doesNotMatch(code, /router\.listTabs/, 'the handler reads the tab list from the router, which hides private windows')
  // One record, one answer: the url must not be read separately from the private flag.
  assert.doesNotMatch(code, /webContentsOf/, 'the handler reads the page from a second source')
  // The second half of the same promise, in the same handler: a private page must not survive in the
  // reference chips either, because the panel seeds one for the page the composer opened on.
  assert.match(code, /withoutPrivateReferences\(request\?\.references/, 'the handler forwards references unchecked')
  assert.match(code, /delete runRequest\.references/, 'a dropped reference must leave no field behind')
  assert.match(code, /siteOfTab\(tab\)/, 'the handler computes the site without the private check')
  assert.doesNotMatch(code, /new URL\(url\)\.hostname/, 'the handler still turns a URL into a site on its own')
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
